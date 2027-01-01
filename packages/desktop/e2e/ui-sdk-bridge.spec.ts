import { expect, test } from "@playwright/test";
import { _electron as electron } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closeApp, electronLaunchArgs } from "./helpers/electron";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, "..");
const mainEntry = path.join(appRoot, "dist", "main", "index.js");
const rendererEntry = path.join(appRoot, "dist", "renderer", "index.html");

/**
 * Drives the host through the *injected* SDK bridge (`window.spherse.*`) rather than
 * hand-written postMessage. The other ui-sdk e2e specs prove the host reacts to raw
 * `spherse:action` messages; this spec proves the @spherse/sdk bundle the server injects
 * into preview iframes actually exposes a working surface — `call()` resolves/rejects via
 * requestId correlation, `fire()` navigates, and the `api.*` / `data.*` namespaces route
 * through to the host handlers.
 */
const BRIDGE_HTML = [
  "<!DOCTYPE html>",
  '<html><head><meta charset="utf-8"></head><body>',
  '<div id="status">ready</div>',
  '<div id="session-event">none</div>',
  '<button id="btn-surface">Check surface</button>',
  '<button id="btn-open">Open file</button>',
  '<button id="btn-data-set">Data set</button>',
  '<button id="btn-data-get">Data get</button>',
  '<button id="btn-agents">List agents</button>',
  '<button id="btn-filetree">File tree</button>',
  '<button id="btn-unknown">Unknown op</button>',
  '<button id="btn-watch">Watch file</button>',
  '<button id="btn-nav">Watch navigate</button>',
  '<button id="btn-host">Get host</button>',
  '<button id="btn-data-query">Data query</button>',
  '<button id="btn-confirm">Confirm</button>',
  '<button id="btn-watch-prefix">Watch prefix</button>',
  '<button id="btn-split-content">Split content</button>',
  '<button id="btn-open-split-html">Open split HTML</button>',
  '<button id="btn-unsplit-content">Unsplit content</button>',
  '<button id="btn-watch-session">Watch session</button>',
  '<button id="btn-create-session-bg">Create session bg</button>',
  '<button id="btn-list-project-sessions">List project sessions</button>',
  "<script>",
  "function show(text){document.getElementById('status').textContent=text;}",
  "document.getElementById('btn-surface').onclick=function(){",
  "  var s=window.spherse;",
  "  show([typeof s, typeof s.call, typeof s.fire, typeof s.getRuntime, typeof s.data, typeof s.api, typeof s.events, typeof s.openFile].join(','));",
  "};",
  "document.getElementById('btn-open').onclick=function(){window.spherse.openFile('world/target-file.md');};",
  "document.getElementById('btn-data-set').onclick=async function(){",
  "  try{var r=await window.spherse.data.set({file:'sdk-bridge.data.json',key:'score',value:99});show('set:'+JSON.stringify(r));}",
  "  catch(e){show('set-err:'+e.message);}",
  "};",
  "document.getElementById('btn-data-get').onclick=async function(){",
  "  try{var r=await window.spherse.data.get({file:'sdk-bridge.data.json',key:'score'});show('get:'+JSON.stringify(r));}",
  "  catch(e){show('get-err:'+e.message);}",
  "};",
  "document.getElementById('btn-agents').onclick=async function(){",
  "  try{var r=await window.spherse.api.agents.list();show('agents:'+(Array.isArray(r)?r.length+' agents':'non-array'));}",
  "  catch(e){show('agents-err:'+e.message);}",
  "};",
  "document.getElementById('btn-filetree').onclick=async function(){",
  "  try{var r=await window.spherse.api.fileTree();show('filetree:'+(Array.isArray(r)?r.length+' entries':'non-array'));}",
  "  catch(e){show('filetree-err:'+e.message);}",
  "};",
  "document.getElementById('btn-unknown').onclick=async function(){",
  "  try{await window.spherse.api.call('nonexistent_op');show('unknown:resolved');}",
  "  catch(e){show('unknown:rejected:'+e.message);}",
  "};",
  "document.getElementById('btn-watch').onclick=function(){",
  "  window.spherse.events.on('file:update',{path:'./sdk-watch.json'},function(e){show('event:'+e.path);});",
  "  show('watching');",
  "};",
  "document.getElementById('btn-nav').onclick=function(){",
  "  window.spherse.events.on('navigate',function(e){show(JSON.stringify(e));});",
  "};",
  "document.getElementById('btn-host').onclick=async function(){",
  "  try{var h=await window.spherse.getHost();show('host:'+h.surface+':'+h.container+':'+h.capabilities.splitPane+':'+h.project.id);}",
  "  catch(e){show('host-err:'+e.message);}",
  "};",
  "document.getElementById('btn-data-query').onclick=async function(){",
  "  try{var r=await window.spherse.data.query({file:'board.data.json',name:'listOpen',params:{status:'open'}});show('query:'+r.total+':'+r.value[0].title);}",
  "  catch(e){show('query-err:'+e.message);}",
  "};",
  "document.getElementById('btn-confirm').onclick=async function(){",
  "  try{var ok=await window.spherse.ui.confirm({title:'Proceed?',message:'Run action?',confirmText:'YesRun'});show('confirm:'+ok);}",
  "  catch(e){show('confirm-err:'+e.message);}",
  "};",
  "document.getElementById('btn-watch-prefix').onclick=function(){",
  "  window.spherse.events.on('file:update',{prefix:'./'},function(e){show('prefix:'+e.path);});",
  "  show('watching-prefix');",
  "};",
  "document.getElementById('btn-split-content').onclick=function(){window.spherse.splitContent('world/target-file.md');};",
  "document.getElementById('btn-open-split-html').onclick=function(){window.spherse.openFile({path:'pages/split-host.html',split:true});};",
  "document.getElementById('btn-unsplit-content').onclick=function(){window.spherse.unsplitContent();};",
  "document.getElementById('btn-watch-session').onclick=function(){",
  "  window.spherse.events.on('session:update',function(e){",
  "    document.getElementById('session-event').textContent='session:'+e.action+':'+e.agentId+':'+e.sessionId;",
  "  });",
  "  show('watching-session');",
  "};",
  "document.getElementById('btn-create-session-bg').onclick=async function(){",
  "  try{var r=await window.spherse.createSession({agentId:'test-agent',name:'SDK Event Session',open:false});show('created:'+r.sessionId);}",
  "  catch(e){show('create-err:'+e.message);}",
  "};",
  "document.getElementById('btn-list-project-sessions').onclick=async function(){",
  "  try{var r=await window.spherse.api.sessions.listProject();var s=r.sessions[0];show('project-sessions:'+r.sessions.length+':'+(s?s.title+':'+s.id:'none'));}",
  "  catch(e){show('project-sessions-err:'+e.message);}",
  "};",
  "document.body.dataset.bridgeReady='true';",
  "</script></body></html>",
].join("\n");

const SPLIT_HOST_HTML = [
  "<!DOCTYPE html>",
  '<html><head><meta charset="utf-8"></head><body>',
  '<div id="split-host">loading</div>',
  "<script>",
  "window.spherse.getHost().then(function(h){",
  "  document.getElementById('split-host').textContent='container:'+h.container;",
  "}).catch(function(e){",
  "  document.getElementById('split-host').textContent='err:'+e.message;",
  "});",
  "</script></body></html>",
].join("\n");

async function createBridgeProject() {
  const root = await mkdtemp(path.join(tmpdir(), "spherse-e2e-bridge-"));
  await mkdir(path.join(root, ".spherse", "agents", "test-agent"), {
    recursive: true,
  });
  const projectId = Math.random().toString(36).slice(2, 10);
  await writeFile(
    path.join(root, ".spherse", "project.yaml"),
    `id: ${projectId}\nname: Test\ncreated: ${Date.now()}\ndefaultModel: gemini-2.5-pro\n`,
  );
  await writeFile(path.join(root, "AGENTS.md"), "# Test\n");
  await mkdir(path.join(root, "world"), { recursive: true });

  await writeFile(
    path.join(root, ".spherse", "agents", "test-agent", "profile.md"),
    [
      "---",
      "id: test-agent",
      "name: Test Agent",
      "type: assistant",
      "model: deepseek-v4-flash",
      "tools: []",
      "---",
      "You are a test agent.",
      "",
    ].join("\n"),
  );

  await writeFile(
    path.join(root, "world", "target-file.md"),
    "# Target File\n",
  );
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "sdk-bridge.html"), BRIDGE_HTML);
  await writeFile(path.join(root, "pages", "split-host.html"), SPLIT_HOST_HTML);
  await writeFile(path.join(root, "pages", "sdk-watch.json"), "{}\n");
  await writeFile(
    path.join(root, "board.data.json"),
    JSON.stringify({
      $manifest: {
        version: 1,
        queries: {
          listOpen: {
            path: "items",
            identity: "id",
            params: { status: { type: "enum", values: ["open", "done"] } },
          },
        },
        mutations: {},
      },
      items: [
        { id: "1", title: "Ship P0", status: "open" },
        { id: "2", title: "Old task", status: "done" },
      ],
    }),
  );

  return { root, bridgeHtmlPath: "pages/sdk-bridge.html", projectId };
}

async function launchApp(project: { root: string; projectId: string }): Promise<{
  app: ElectronApplication;
  page: Page;
}> {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "spherse-e2e-bridge-user-"));
  const app = await electron.launch({
    args: electronLaunchArgs(mainEntry, userDataDir),
    cwd: appRoot,
    env: {
      ...process.env,
      NODE_ENV: "test",
      ELECTRON_ENABLE_LOGGING: "1",
      XDG_CONFIG_HOME: userDataDir,
    },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(async ({ id, projectRoot }) => {
    await window.electronAPI.openProject(projectRoot);
    await window.electronAPI.addOpenProject(id, projectRoot);
    await window.electronAPI.setLastActiveProject(id);
  }, { id: project.projectId, projectRoot: project.root });
  return { app, page };
}

async function openBridge(page: Page, project: { projectId: string; bridgeHtmlPath: string }) {
  const projectUrl = `/project/${project.projectId}`;
  await page.goto(
    `file://${rendererEntry}?e2e=${Date.now()}#${projectUrl}/content?path=${encodeURIComponent(project.bridgeHtmlPath)}`,
  );
  const frame = page.frameLocator("[data-split-main] iframe");
  await expect(frame.locator("#btn-surface")).toBeVisible({ timeout: 30_000 });
  await expect(frame.locator("body")).toHaveAttribute("data-bridge-ready", "true");
  return frame;
}

test("window.spherse is injected with the documented surface", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);
    await frame.locator("#btn-surface").click();
    await expect(frame.locator("#status")).toHaveText(
      "object,function,function,function,object,object,object,function",
      { timeout: 10_000 },
    );
  } finally {
    await closeApp(app);
  }
});

test("spherse.openFile() (fire) navigates the host", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);
    await frame.locator("#btn-open").click();
    await expect(page).toHaveURL(
      new RegExp(
        `#/project/${project.projectId}/content\\?path=world%2Ftarget-file\\.md`,
      ),
    );
  } finally {
    await closeApp(app);
  }
});

test("spherse.data.set/get round-trip resolves via call()", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);
    await frame.locator("#btn-data-set").click();
    await expect(frame.locator("#status")).toHaveText("set:99", { timeout: 10_000 });

    await frame.locator("#btn-data-get").click();
    await expect(frame.locator("#status")).toHaveText("get:99", { timeout: 10_000 });
  } finally {
    await closeApp(app);
  }
});

test("spherse.api.agents.list() bridges to the server HTTP allowlist", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);
    await frame.locator("#btn-agents").click();
    await expect(frame.locator("#status")).toHaveText("agents:1 agents", { timeout: 10_000 });
  } finally {
    await closeApp(app);
  }
});

test("spherse.api.fileTree() bridges to the server HTTP allowlist", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);
    await frame.locator("#btn-filetree").click();
    const status = frame.locator("#status");
    await expect(status).toHaveText(/filetree:\d+ entries/, { timeout: 10_000 });
    const text = (await status.textContent()) ?? "";
    const count = Number.parseInt(text.match(/filetree:(\d+)/)![1], 10);
    // At least AGENTS.md, the html fixture, and the target file exist.
    expect(count).toBeGreaterThanOrEqual(3);
  } finally {
    await closeApp(app);
  }
});

test("spherse.api.call() rejects when the op is not allowlisted", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);
    await frame.locator("#btn-unknown").click();
    await expect(frame.locator("#status")).toHaveText("unknown:rejected:unknown_op", {
      timeout: 10_000,
    });
  } finally {
    await closeApp(app);
  }
});

test("spherse.events.on() receives filtered file:update events", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);
    await frame.locator("#btn-watch").click();
    await expect(frame.locator("#status")).toHaveText("watching");

    await writeFile(path.join(project.root, "pages", "sdk-watch.json"), '{"updated":true}\n');

    await expect(frame.locator("#status")).toHaveText(
      "event:pages/sdk-watch.json",
      { timeout: 10_000 },
    );
  } finally {
    await closeApp(app);
  }
});

test("spherse.events.on('navigate') replays the current navigation state on subscribe", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);
    await frame.locator("#btn-nav").click();

    await expect(frame.locator("#status")).toHaveText(
      JSON.stringify({ kind: "file", path: "pages/sdk-bridge.html" }),
      { timeout: 10_000 },
    );
  } finally {
    await closeApp(app);
  }
});

test("spherse.getHost(), data.query(), ui.confirm(), and prefix file:update work end-to-end", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);

    await frame.locator("#btn-host").click();
    await expect(frame.locator("#status")).toHaveText(
      `host:desktop:content-preview:true:${project.projectId}`,
      { timeout: 10_000 },
    );

    await frame.locator("#btn-data-query").click();
    await expect(frame.locator("#status")).toHaveText("query:1:Ship P0", { timeout: 10_000 });

    await frame.locator("#btn-confirm").click();
    await expect(page.getByText("Proceed?")).toBeVisible({ timeout: 5_000 });
    await page.getByRole("button", { name: "YesRun" }).click();
    await expect(frame.locator("#status")).toHaveText("confirm:true", { timeout: 10_000 });

    await frame.locator("#btn-watch-prefix").click();
    await expect(frame.locator("#status")).toHaveText("watching-prefix");
    await writeFile(path.join(project.root, "pages", "added.txt"), "hi\n");
    await expect(frame.locator("#status")).toHaveText("prefix:pages/added.txt", { timeout: 10_000 });
  } finally {
    await closeApp(app);
  }
});

test("spherse.splitContent(), openFile({ split }), and unsplitContent() manage the split pane end-to-end", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);
    const splitPane = page.locator("[data-split-pane]");
    await expect(splitPane).toBeHidden();

    await frame.locator("#btn-split-content").click();
    await expect(splitPane).toBeVisible({ timeout: 10_000 });
    await expect(splitPane).toContainText("Target File", { timeout: 10_000 });

    await frame.locator("#btn-open-split-html").click();
    const splitFrame = page.frameLocator("[data-split-pane] iframe");
    await expect(splitFrame.locator("#split-host")).toHaveText("container:split-pane", {
      timeout: 15_000,
    });

    await frame.locator("#btn-unsplit-content").click();
    await expect(splitPane).toBeHidden({ timeout: 10_000 });
  } finally {
    await closeApp(app);
  }
});

test("spherse.events.on('session:update') and api.sessions.listProject() work end-to-end", async () => {
  const project = await createBridgeProject();
  const { app, page } = await launchApp(project);

  try {
    const frame = await openBridge(page, project);

    await frame.locator("#btn-watch-session").click();
    await expect(frame.locator("#status")).toHaveText("watching-session");

    await frame.locator("#btn-create-session-bg").click();
    const status = frame.locator("#status");
    await expect(status).toHaveText(/^created:.+/, { timeout: 10_000 });
    const createdText = (await status.textContent()) ?? "";
    const sessionId = createdText.slice("created:".length);
    expect(sessionId.length).toBeGreaterThan(0);

    await expect(frame.locator("#session-event")).toHaveText(
      `session:created:test-agent:${sessionId}`,
      { timeout: 10_000 },
    );

    await frame.locator("#btn-list-project-sessions").click();
    await expect(status).toHaveText(
      `project-sessions:1:SDK Event Session:${sessionId}`,
      { timeout: 10_000 },
    );
  } finally {
    await closeApp(app);
  }
});
