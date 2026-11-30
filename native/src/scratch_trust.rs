//! Trusts the scratch folder on this host for Claude Code and GitHub Copilot, so neither asks
//! whether to trust a new Scratch folder before starting: Komla made it, empty, so it holds
//! nothing for that question to guard against. The desktop does the same for its own computer's
//! Scratch folders (src/main/services/workspace/scratch-trust.ts).
//!
//! Both trust a folder inside a trusted one, so the scratch folder holding them all is trusted
//! once: in `~/.claude.json` for Claude Code, whose trust stops at a repository's root, so a
//! repository cloned into a Scratch folder still asks, and in `~/.copilot/config.json` for
//! Copilot. Other agents need nothing: Codex asks only in a repository, and the ones that ask
//! anyway are started with a flag that skips it. An agent's config that's missing is left
//! missing.
//!
//! SSH hosts are Linux or macOS, and the desktop runs this there through a POSIX shell, so it
//! takes only POSIX paths: a Windows path, with its drive prefix, is never a Scratch folder.

use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use anyhow::{bail, Context};
use serde_json::{Map, Value};

use crate::offline_workspace::SCRATCH_DIRECTORY;

/// Where Claude Code's and Copilot's config is.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct AgentConfig {
    pub(crate) claude_json: PathBuf,
    pub(crate) copilot_config: PathBuf,
}

impl AgentConfig {
    /// Under `home`, where the agents keep it unless told otherwise.
    #[cfg(all(test, unix))]
    pub(crate) fn in_home(home: &Path) -> Self {
        Self {
            claude_json: home.join(".claude.json"),
            copilot_config: home.join(".copilot/config.json"),
        }
    }

    /// Where this process's CLAUDE_CONFIG_DIR, COPILOT_HOME and HOME say it is.
    pub(crate) fn from_environment() -> Option<Self> {
        let variable = |name| std::env::var_os(name).filter(|value| !value.is_empty());
        let home = variable("HOME").map(PathBuf::from);
        let claude_json = match variable("CLAUDE_CONFIG_DIR") {
            Some(directory) => PathBuf::from(directory).join(".claude.json"),
            None => home.as_ref()?.join(".claude.json"),
        };
        let copilot_home = match variable("COPILOT_HOME") {
            Some(directory) => PathBuf::from(directory),
            None => home.as_ref()?.join(".copilot"),
        };
        Some(Self {
            claude_json,
            copilot_config: copilot_home.join("config.json"),
        })
    }
}

/// Run by the desktop over SSH after it makes a Scratch folder on this host.
pub(crate) fn command(args: &[String]) -> anyhow::Result<()> {
    let [folder] = args else {
        bail!("usage: komla __trust-scratch-folder <folder>");
    };
    let config = AgentConfig::from_environment().context("HOME is not set")?;
    trust_scratch_folder(&config, Path::new(folder))
}

/// Trusts the scratch folder `folder` is directly in, in the agents' `config`. Each agent is
/// tried even when the other fails.
pub(crate) fn trust_scratch_folder(config: &AgentConfig, folder: &Path) -> anyhow::Result<()> {
    // Checked as given, so a scratch folder that links elsewhere still counts.
    let is_scratch_folder = folder.parent().is_some_and(|root| {
        root.file_name()
            .is_some_and(|name| name == SCRATCH_DIRECTORY)
    }) && folder
        .components()
        .all(|part| matches!(part, Component::Normal(_) | Component::RootDir));
    if !is_scratch_folder {
        bail!("{} is not a Scratch folder", folder.display());
    }
    // The agents key trust by the real path.
    let folder = fs::canonicalize(folder)
        .with_context(|| format!("could not resolve {}", folder.display()))?;
    let root = folder
        .parent()
        .with_context(|| format!("{} is not a Scratch folder", folder.display()))?;
    let root = root
        .to_str()
        .with_context(|| format!("{} is not valid UTF-8", root.display()))?;
    let mut failures = Vec::new();
    if let Err(error) = trust_for_claude_code(&config.claude_json, root) {
        failures.push(format!("Claude Code: {error:#}"));
    }
    if let Err(error) = trust_for_copilot(&config.copilot_config, root) {
        failures.push(format!("Copilot: {error:#}"));
    }
    if failures.is_empty() {
        Ok(())
    } else {
        bail!(
            "could not trust the Scratch folder for {}",
            failures.join("; ")
        )
    }
}

fn read_existing(path: &Path) -> anyhow::Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("could not read {}", path.display())),
    }
}

/// The JSON object in `content`, `{}` when it's blank.
fn json_object(path: &Path, content: &str) -> anyhow::Result<Map<String, Value>> {
    if content.trim().is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_str(content)
        .with_context(|| format!("{} is not JSON", path.display()))?
    {
        Value::Object(object) => Ok(object),
        _ => bail!("{} is not a JSON object", path.display()),
    }
}

/// Writes in place, so links, ownership and permissions are kept.
fn write_in_place(path: &Path, content: &str) -> anyhow::Result<()> {
    fs::write(path, content).with_context(|| format!("could not write {}", path.display()))
}

fn trust_for_claude_code(path: &Path, root: &str) -> anyhow::Result<()> {
    let Some(content) = read_existing(path)? else {
        return Ok(());
    };
    let mut config = json_object(path, &content)?;
    let projects = config
        .entry("projects")
        .or_insert_with(|| Value::Object(Map::new()));
    let Some(projects) = projects.as_object_mut() else {
        bail!("projects in {} is not an object", path.display());
    };
    let project = projects
        .entry(root)
        .or_insert_with(|| Value::Object(Map::new()));
    let Some(project) = project.as_object_mut() else {
        bail!("projects[{root}] in {} is not an object", path.display());
    };
    if project.get("hasTrustDialogAccepted") == Some(&Value::Bool(true)) {
        return Ok(());
    }
    project.insert("hasTrustDialogAccepted".to_owned(), Value::Bool(true));
    write_in_place(path, &serde_json::to_string_pretty(&config)?)
}

/// Copilot's config.json is JSON after a few `//` lines saying not to edit it by hand.
fn trust_for_copilot(path: &Path, root: &str) -> anyhow::Result<()> {
    let Some(content) = read_existing(path)? else {
        return Ok(());
    };
    let header_length: usize = content
        .split_inclusive('\n')
        .take_while(|line| line.trim_start().starts_with("//"))
        .map(str::len)
        .sum();
    let (header, json) = content.split_at(header_length);
    let mut config = json_object(path, json)?;
    let folders = config
        .entry("trustedFolders")
        .or_insert_with(|| Value::Array(Vec::new()));
    let Some(folders) = folders.as_array_mut() else {
        bail!("trustedFolders in {} is not a list", path.display());
    };
    if folders
        .iter()
        .any(|folder| folder.as_str().map(Path::new) == Some(Path::new(root)))
    {
        return Ok(());
    }
    folders.push(Value::String(root.to_owned()));
    write_in_place(
        path,
        &format!("{header}{}\n", serde_json::to_string_pretty(&config)?),
    )
}

// Only POSIX paths are Scratch folders here, so the tests run where SSH hosts do.
#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn scratch(home: &Path, name: &str) -> PathBuf {
        let folder = home.join(".komla").join(SCRATCH_DIRECTORY).join(name);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn root(home: &Path) -> String {
        fs::canonicalize(home.join(".komla").join(SCRATCH_DIRECTORY))
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned()
    }

    fn json(path: &Path) -> Value {
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn trusts_the_scratch_root_once_for_claude_code() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        fs::write(
            home.join(".claude.json"),
            r#"{"theme":"dark","projects":{"/code/app":{"allowedTools":["Bash"]}}}"#,
        )
        .unwrap();

        trust_scratch_folder(&AgentConfig::in_home(home), &scratch(home, "swift-fox")).unwrap();
        let first = fs::read_to_string(home.join(".claude.json")).unwrap();
        trust_scratch_folder(&AgentConfig::in_home(home), &scratch(home, "calm-owl")).unwrap();

        assert_eq!(
            json(&home.join(".claude.json")),
            serde_json::json!({
                "theme": "dark",
                "projects": {
                    "/code/app": {"allowedTools": ["Bash"]},
                    root(home): {"hasTrustDialogAccepted": true},
                },
            })
        );
        assert_eq!(
            fs::read_to_string(home.join(".claude.json")).unwrap(),
            first
        );
    }

    #[test]
    fn trusts_the_scratch_root_once_for_copilot_keeping_its_header() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        fs::create_dir(home.join(".copilot")).unwrap();
        let header =
            "// User settings belong in settings.json.\n// This file is managed automatically.\n";
        fs::write(
            home.join(".copilot/config.json"),
            format!("{header}{{\n  \"firstLaunchAt\": \"x\",\n  \"trustedFolders\": [\"/code/app\"]\n}}\n"),
        )
        .unwrap();

        trust_scratch_folder(&AgentConfig::in_home(home), &scratch(home, "swift-fox")).unwrap();
        trust_scratch_folder(&AgentConfig::in_home(home), &scratch(home, "calm-owl")).unwrap();

        let content = fs::read_to_string(home.join(".copilot/config.json")).unwrap();
        assert!(content.starts_with(header), "{content}");
        assert_eq!(
            serde_json::from_str::<Value>(&content[header.len()..]).unwrap(),
            serde_json::json!({"firstLaunchAt": "x", "trustedFolders": ["/code/app", root(home)]})
        );
    }

    #[test]
    fn counts_the_root_as_trusted_for_copilot_however_it_is_spelled() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        fs::create_dir(home.join(".copilot")).unwrap();
        let folder = scratch(home, "swift-fox");
        let content = format!("{{\"trustedFolders\": [\"{}/\"]}}", root(home));
        fs::write(home.join(".copilot/config.json"), &content).unwrap();

        trust_scratch_folder(&AgentConfig::in_home(home), &folder).unwrap();

        assert_eq!(
            fs::read_to_string(home.join(".copilot/config.json")).unwrap(),
            content
        );
    }

    #[test]
    fn leaves_agents_without_config_alone() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        fs::create_dir(home.join(".copilot")).unwrap();

        trust_scratch_folder(&AgentConfig::in_home(home), &scratch(home, "swift-fox")).unwrap();

        assert!(!home.join(".claude.json").exists());
        assert!(!home.join(".copilot/config.json").exists());
    }

    #[test]
    fn still_trusts_for_copilot_when_claude_json_is_unreadable() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        fs::write(home.join(".claude.json"), "{ not json").unwrap();
        fs::create_dir(home.join(".copilot")).unwrap();
        fs::write(home.join(".copilot/config.json"), "{}").unwrap();

        let error = trust_scratch_folder(&AgentConfig::in_home(home), &scratch(home, "swift-fox"))
            .unwrap_err();

        assert!(format!("{error:#}").contains("Claude Code"));
        assert_eq!(
            fs::read_to_string(home.join(".claude.json")).unwrap(),
            "{ not json"
        );
        assert_eq!(
            json(&home.join(".copilot/config.json"))["trustedFolders"],
            serde_json::json!([root(home)])
        );
    }

    #[test]
    fn leaves_a_copilot_config_it_cannot_read_as_it_is() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        fs::create_dir(home.join(".copilot")).unwrap();
        for content in ["{ \"trustedFolders\": \"/code\" }", "{ /* note */ }", "[]"] {
            fs::write(home.join(".copilot/config.json"), content).unwrap();

            assert!(
                trust_scratch_folder(&AgentConfig::in_home(home), &scratch(home, "swift-fox"))
                    .is_err()
            );
            assert_eq!(
                fs::read_to_string(home.join(".copilot/config.json")).unwrap(),
                content
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn trusts_in_a_scratch_folder_that_links_elsewhere() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        fs::write(home.join(".claude.json"), "{}").unwrap();
        let elsewhere = home.join("data/komla-tmp");
        fs::create_dir_all(elsewhere.join("swift-fox")).unwrap();
        fs::create_dir(home.join(".komla")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, home.join(".komla/scratch")).unwrap();

        trust_scratch_folder(
            &AgentConfig::in_home(home),
            &home.join(".komla/scratch/swift-fox"),
        )
        .unwrap();

        let real = fs::canonicalize(&elsewhere).unwrap();
        assert_eq!(
            json(&home.join(".claude.json"))["projects"][real.to_str().unwrap()]
                ["hasTrustDialogAccepted"],
            true
        );
    }

    #[test]
    fn refuses_a_folder_reached_through_dot_dot() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        fs::write(home.join(".claude.json"), "{}").unwrap();
        scratch(home, "swift-fox");
        fs::create_dir_all(home.join("code/x")).unwrap();

        assert!(trust_scratch_folder(
            &AgentConfig::in_home(home),
            &home.join(".komla/scratch/../../code/x"),
        )
        .is_err());
        assert_eq!(fs::read_to_string(home.join(".claude.json")).unwrap(), "{}");
    }

    #[test]
    fn refuses_a_folder_outside_a_scratch_folder() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        fs::write(home.join(".claude.json"), "{}").unwrap();
        let folder = home.join("code");
        fs::create_dir(&folder).unwrap();

        assert!(trust_scratch_folder(&AgentConfig::in_home(home), &folder).is_err());
        assert_eq!(fs::read_to_string(home.join(".claude.json")).unwrap(), "{}");
    }
}
