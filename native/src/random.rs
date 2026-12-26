use anyhow::Context;

pub(crate) fn random_bytes<const N: usize>() -> anyhow::Result<[u8; N]> {
    let mut bytes = [0_u8; N];
    getrandom::getrandom(&mut bytes).context("could not read random bytes")?;
    Ok(bytes)
}
