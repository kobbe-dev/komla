// npm run app:screenshot -- --steps e2e/app-screenshot/performance.ts
// A fresh sandbox with real shells, optionally streaming synthetic output.
import { test } from '@playwright/test';

import type { Steps } from './steps';

function summary(samples: number[]) {
  if (!samples.length) throw new Error('No timing samples');
  const sorted = [...samples].sort((a, b) => a - b);
  const median =
    (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
  return {
    samples: sorted.length,
    median: Math.round(median * 10) / 10,
    p90: Math.round(sorted[Math.ceil(sorted.length * 0.9) - 1] * 10) / 10,
  };
}

const steps: Steps = async ({ page, app, expect }) => {
  const lifecycle = process.env.KOMLA_PERF_LIFECYCLE === '1';
  const dwellMs = lifecycle ? 550 : 150;
  if (lifecycle) test.setTimeout(270_000);
  const count = Number(process.env.KOMLA_PERF_WORKSPACES ?? 10);
  if (!Number.isInteger(count) || count < 10 || count > 20) throw new Error('Use 10–20 workspaces');
  await page.evaluate(async (n) => {
    const [{ id: windowId }] = await window.api.getAllWindowIds();
    for (let i = 0; i < n; i++) {
      const customName = 'Bench-' + String(i).padStart(2, '0');
      const result = await window.api.createWorkspace({
        mode: 'worktree',
        projectId: 'e2e-project',
        branchName: 'shot/' + customName,
        customName,
        windowId,
      });
      if ('__workspaceCreateError' in result) throw new Error(JSON.stringify(result));
    }
  }, count);
  await expect
    .poll(
      () =>
        page.evaluate(
          async () =>
            (await window.api.getWorkspaces()).filter((w) => w.terminals[0]?.status === 'running')
              .length
        ),
      { timeout: 30000 }
    )
    .toBe(count);
  // Load all workspaces together without opening any of them.
  await page.reload();
  const expand = page.getByRole('button', { name: 'Expand sidebar' });
  await page.getByRole('button', { name: 'New Workspace' }).first().waitFor();
  if (await expand.isVisible()) await expand.click();
  await expect(page.locator('.workspace-card-hover')).toHaveCount(count);
  await page.waitForTimeout(1000);
  const streaming = process.env.KOMLA_PERF_STREAM === '1';
  async function visit({
    stream,
    dwellMs,
    returning,
  }: {
    stream: boolean;
    dwellMs: number;
    returning: boolean;
  }) {
    const workspaces = (await window.api.getWorkspaces()).sort((a, b) =>
      a.customName!.localeCompare(b.customName!)
    );
    // Leave the last shell idle for the echo test. Use fixed, bounded output in
    // the sandbox and verify each producer is still printing during the last lap.
    const producers = new Set(stream ? workspaces.slice(0, -1).map((w) => w.terminals[0].id) : []);
    const seen = new Set<string>();
    const stop = window.api.onPtyData((id, data) => {
      if (producers.has(id) && data.includes('komla-stream-')) seen.add(id);
    });
    for (const id of producers) {
      window.api.sendInput(
        id,
        `node -e "let i=0;setInterval(()=>{console.log('komla-stream-'+i++);if(i===600)process.exit()},100)"\r`
      );
    }
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const first: number[] = [],
      repeat: number[] = [];
    const switchRenderers = { dom: 0, webgl: 0 };
    let terminalId = '';
    const destinations = returning ? workspaces.slice(-2, -1) : workspaces;
    const laps = returning ? 1 : 3;
    for (let round = 0; round < laps; round++) {
      seen.clear();
      for (const ws of destinations) {
        terminalId = ws.terminals[0].id;
        const card = Array.from(
          document.querySelectorAll<HTMLElement>('.workspace-card-hover')
        ).find((el) => el.textContent?.includes(ws.customName!));
        if (!card) throw new Error('Missing card ' + ws.customName);
        const tab = '[data-tab-id="' + CSS.escape(terminalId) + '"]';
        // Hidden workspaces keep their xterm textareas mounted during a switch.
        const input = '[data-terminal-id="' + CSS.escape(terminalId) + '"] .xterm-helper-textarea';
        if (document.querySelector(tab)) continue;
        await frame();
        const start = performance.now();
        card.click();
        do {
          await frame();
          if (performance.now() - start > 5000)
            throw new Error('No focused terminal in ' + ws.customName);
        } while (!document.querySelector(tab) || !document.activeElement?.matches(input));
        (round === 0 ? first : repeat).push(performance.now() - start);
        const screen = document.activeElement?.closest('.xterm')?.querySelector('.xterm-screen');
        if (!screen) throw new Error('Missing terminal screen');
        // A 2D overlay can precede the WebGL canvas. xterm removes its DOM
        // rows when it switches to WebGL.
        if (screen.querySelector('.xterm-rows')) switchRenderers.dom++;
        else if (screen.querySelector('canvas')) switchRenderers.webgl++;
        else throw new Error('Unknown terminal renderer');
        await new Promise((resolve) => setTimeout(resolve, dwellMs));
      }
    }
    stop();
    if (seen.size !== producers.size) throw new Error('Missing output from a streaming shell');
    return { first, repeat, terminalId, switchRenderers };
  }
  const { first, repeat, terminalId, switchRenderers } = await page.evaluate(visit, {
    stream: streaming,
    dwellMs,
    returning: false,
  });
  // Watch the renderer receive the shell's echo. This also works with WebGL, where
  // the terminal's text isn't in the DOM. Keep only one key outstanding.
  const echoes: number[] = [];
  for (const key of 'abcdefghijkl') {
    const listener = await page.evaluateHandle(
      ({ key, terminalId }) => ({
        echo: new Promise<number>((resolve, reject) => {
          let start: number | undefined;
          const timer = setTimeout(() => {
            stop();
            reject(new Error('No shell echo for ' + key));
          }, 3000);
          window.addEventListener(
            'keydown',
            () => {
              start = performance.now();
            },
            { once: true, capture: true }
          );
          const stop = window.api.onPtyData((id, data) => {
            if (start === undefined || id !== terminalId || !data.includes(key)) return;
            clearTimeout(timer);
            stop();
            resolve(performance.now() - start);
          });
        }),
      }),
      { key, terminalId }
    );
    await page.keyboard.press(key);
    echoes.push(await listener.evaluate(({ echo }) => echo));
    await listener.dispose();
  }
  await page.keyboard.press('Control+u');
  const metrics = () =>
    app.evaluate(({ app }) =>
      app.getAppMetrics().map(({ type, cpu, memory }) => ({
        type,
        cpu: cpu.percentCPUUsage,
        kib: memory.workingSetSize,
      }))
    );
  await page.waitForTimeout(1000);
  await metrics();
  await page.waitForTimeout(5000);
  const sample = await metrics();
  if (streaming) {
    // A slow lap can outlast the bounded producers. Only label CPU as streaming
    // if every producer is still printing after the sampling window.
    const active = await page.evaluate(async () => {
      const ids = new Set<string>();
      const stop = window.api.onPtyData((id, data) => {
        if (data.includes('komla-stream-')) ids.add(id);
      });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      stop();
      return ids.size;
    });
    if (active !== count - 1) throw new Error('Streaming stopped during CPU sampling');
  }
  const readGraphics = () =>
    page.evaluate(() => {
      const canvases = document.querySelectorAll<HTMLCanvasElement>('.xterm-screen > canvas');
      const contexts = Array.from(canvases, (canvas) => canvas.getContext('webgl2')).filter(
        (gl) => gl && !gl.isContextLost()
      );
      const gl = contexts[0];
      const debug = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        webglContexts: contexts.length,
        renderer: gl ? gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) : null,
      };
    });
  function memory(processes: typeof sample) {
    const mib = (group: typeof sample) =>
      Math.round(group.reduce((sum, p) => sum + p.kib, 0) / 1024);
    const gpu = processes.filter((p) => p.type === 'GPU');
    return {
      workingSetMiB: mib(processes),
      rendererMiB: mib(processes.filter((p) => p.type === 'Tab')),
      gpuProcessMiB: gpu.length ? mib(gpu) : null,
    };
  }
  const graphics = await readGraphics();
  const snapshot = async () => ({ ...(await readGraphics()), ...memory(await metrics()) });
  // Let all hidden contexts pass the two-minute retention window, then revisit
  // the preceding workspace. Keep this single sample out of the three laps.
  let returnVisit;
  if (lifecycle) {
    // Give the one-minute producers time to exit before comparing idle memory
    // with and without the hidden contexts. Keep the total wait at 123 seconds.
    await page.waitForTimeout(65_000);
    const retained = await snapshot();
    await page.waitForTimeout(58_000);
    const hidden = await snapshot();
    const result = await page.evaluate(visit, { stream: false, dwellMs, returning: true });
    const focusMs = summary(result.first).median;
    returnVisit = { retained, hidden, focusMs, after: await snapshot() };
  }
  console.log(
    'Komla performance',
    JSON.stringify({
      platform: process.platform,
      workspaces: count,
      dwellMs,
      returnVisit,
      streamingShells: streaming ? count - 1 : 0,
      switchRenderers,
      finalGraphics: graphics,
      firstSwitchMs: summary(first),
      repeatSwitchMs: summary(repeat),
      keyToEchoMs: summary(echoes),
      [streaming ? 'streamCpuPercent' : 'idleCpuPercent']: Number(
        sample.reduce((sum, p) => sum + p.cpu, 0).toFixed(3)
      ),
      ...memory(sample),
    })
  );
};
export default steps;
