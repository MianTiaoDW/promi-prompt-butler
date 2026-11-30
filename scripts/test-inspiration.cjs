// Run with: node scripts/test-inspiration.cjs (after npm run build; Playwright optional via NODE_PATH).
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const esbuild = require("esbuild");
const sharp = require("sharp");

async function runUnitChecks() {
  const result = await esbuild.build({
    stdin: {
      contents: 'export * from "./src/lib/inspiration-library";',
      resolveDir: path.resolve(__dirname, "..")
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs"
  });
  const loaded = { exports: {} };
  new Function("module", "exports", "require", result.outputFiles[0].text)(loaded, loaded.exports, require);
  const api = loaded.exports;

  assert.equal(api.validateInspirationFolderName("  张三  "), "张三");
  assert.throws(() => api.validateInspirationFolderName("   "), /请输入文件夹名称/);
  assert.throws(() => api.validateInspirationFolderName("../hack"), /不能包含/);
  assert.throws(() => api.validateInspirationFolderName("a:b"), /不能包含/);
  assert.throws(() => api.validateInspirationFolderName("CON"), /保留名/);

  const sorted = api.sortInspirationFolders(
    [
      { name: "分镜参考", count: 2 },
      { name: "张三", count: 1 }
    ],
    { 张三: { color: "purple", order: 0 }, 分镜参考: { color: "green", order: 1 } }
  );
  assert.deepEqual(sorted.map((f) => [f.name, f.color]), [["张三", "purple"], ["分镜参考", "green"]]);

  const fakeTransfer = {
    getData: (type) => (type === "text/html" ? '<div><img src="https://example.com/a.png?x=1&amp;y=2" /></div>' : "")
  };
  assert.equal(api.extractDroppedImageUrl(fakeTransfer), "https://example.com/a.png?x=1&y=2");

  const norm = api.normalizeInspirationConfig(null);
  assert.equal(norm.configured, false);
  assert.equal(norm.captureMode, "confirm");
  console.log("PASS: inspiration library unit checks");
}

function sendNativeHost(exePath, message) {
  return new Promise((resolve, reject) => {
    const child = spawn(exePath, [], { stdio: ["pipe", "pipe", "pipe"] });
    const chunks = [];
    let stderr = "";
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => {
      try {
        const buf = Buffer.concat(chunks);
        if (buf.length < 4) return reject(new Error(`Empty response (exit ${code}): ${stderr}`));
        const len = buf.readInt32LE(0);
        const json = JSON.parse(buf.subarray(4, 4 + len).toString("utf8"));
        resolve(json);
      } catch (err) {
        reject(err);
      }
    });
    const payload = Buffer.from(JSON.stringify(message), "utf8");
    const header = Buffer.alloc(4);
    header.writeInt32LE(payload.length, 0);
    child.stdin.write(Buffer.concat([header, payload]));
    child.stdin.end();
  });
}

async function runNativeHostSmokeTest() {
  if (process.platform !== "win32") return;
  const csc = path.join(process.env.WINDIR || "C:\\Windows", "Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe");
  if (!fs.existsSync(csc)) {
    console.log("SKIP: .NET csc.exe not found");
    return;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "promi-insp-host-"));
  const exePath = path.join(tempDir, "PromptButler.TopMostHost.exe");
  const rootDir = path.join(tempDir, "Promi灵感收藏集");
  try {
    execFileSync(csc, [
      "/nologo",
      "/target:exe",
      "/platform:x64",
      `/out:${exePath}`,
      "/reference:System.Web.Extensions.dll",
      "/reference:System.Drawing.dll",
      "/reference:System.Windows.Forms.dll",
      "/reference:Microsoft.VisualBasic.dll",
      path.resolve(__dirname, "../native/PromptButler.TopMostHost/FrameworkHost.cs")
    ]);

    const ping = await sendNativeHost(exePath, { type: "inspiration:ping" });
    assert.equal(ping.ok, true);
    assert(ping.capabilities.includes("fs-sync"));
    assert(ping.capabilities.includes("recycle-bin"));
    assert(ping.capabilities.includes("clipboard-capture"));
    assert(ping.capabilities.includes("batch-thumbnails"));

    const created = await sendNativeHost(exePath, { type: "inspiration:create-folder", rootDir, folderName: "张三" });
    assert.equal(created.ok, true);
    assert(fs.existsSync(path.join(rootDir, "张三")), "Folder 张三 must exist on disk");

    const pngBuf = await sharp({ create: { width: 320, height: 180, channels: 3, background: "#2563eb" } }).png().toBuffer();
    const dataUrl = "data:image/png;base64," + pngBuf.toString("base64");
    const saved = await sendNativeHost(exePath, {
      type: "inspiration:save-image",
      rootDir,
      folderName: "",
      dataUrl,
      fileName: "sample.png"
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.item.width, 320);
    assert.equal(saved.item.height, 180);
    assert(fs.existsSync(path.join(rootDir, saved.item.name)));
    assert(saved.thumbnailUrl.startsWith("data:image/"));

    const listed1 = await sendNativeHost(exePath, { type: "inspiration:list", rootDir });
    assert.equal(listed1.ok, true);
    assert.equal(listed1.folders.length, 1);
    assert.equal(listed1.folders[0].name, "张三");
    assert.equal(listed1.images.length, 1);

    const batchThumbs = await sendNativeHost(exePath, {
      type: "inspiration:thumbnails-batch",
      rootDir,
      relativePaths: [saved.item.id],
      maxSize: 260
    });
    assert.equal(batchThumbs.ok, true);
    assert(batchThumbs.thumbnails[saved.item.id].startsWith("data:image/"), "Batch thumbnail API must return valid dataUrl");

    const moved = await sendNativeHost(exePath, {
      type: "inspiration:move-images",
      rootDir,
      relativePaths: [saved.item.id],
      targetFolder: "张三"
    });
    assert.equal(moved.ok, true);
    assert.equal(moved.moved.length, 1);
    assert(fs.existsSync(path.join(rootDir, "张三", saved.item.name)), "Image must be moved into 张三 on disk");

    const fullImg = await sendNativeHost(exePath, {
      type: "inspiration:read-image",
      rootDir,
      relativePath: moved.moved[0].to,
      maxDimension: 0,
      chunkIndex: 0
    });
    assert.equal(fullImg.ok, true);
    assert(fullImg.chunk.length > 0);

    const renamed = await sendNativeHost(exePath, {
      type: "inspiration:rename-folder",
      rootDir,
      oldName: "张三",
      newName: "李四"
    });
    assert.equal(renamed.ok, true);
    assert(fs.existsSync(path.join(rootDir, "李四", saved.item.name)));

    const deletedImg = await sendNativeHost(exePath, {
      type: "inspiration:delete-images",
      rootDir,
      relativePaths: [`李四/${saved.item.name}`]
    });
    assert.equal(deletedImg.ok, true);
    assert.equal(deletedImg.recycled, true);
    assert(!fs.existsSync(path.join(rootDir, "李四", saved.item.name)));

    const deletedFolder = await sendNativeHost(exePath, {
      type: "inspiration:delete-folder",
      rootDir,
      folderName: "李四"
    });
    assert.equal(deletedFolder.ok, true);
    assert.equal(deletedFolder.recycled, true);
    assert(!fs.existsSync(path.join(rootDir, "李四")));

    console.log("PASS: compiled Windows Native Host filesystem sync, move, rename, thumbnail & Recycle Bin");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function runBrowserChecks() {
  let chromium;
  try {
    ({ chromium } = require("playwright"));
  } catch {
    console.log("SKIP: playwright not found in NODE_PATH");
    return;
  }

  const sampleImages = await Promise.all([
    { color: "#0467fb", w: 640, h: 360 },
    { color: "#10b981", w: 480, h: 640 },
    { color: "#f59e0b", w: 500, h: 500 }
  ].map(async ({ color, w, h }) => {
    const buf = await sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
    return { dataUrl: "data:image/png;base64," + buf.toString("base64"), width: w, height: h };
  }));

  const dist = path.resolve(__dirname, "../dist");
  const server = http.createServer((req, res) => {
    const file = path.resolve(dist, `.${new URL(req.url, "http://localhost").pathname}`);
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader("Content-Type", file.endsWith(".js") ? "application/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".html") ? "text/html" : "application/octet-stream");
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true, channel: "chrome" });

  try {
    for (const theme of ["light", "dark"]) {
      const context = await browser.newContext({ viewport: { width: 520, height: 900 } });
      await context.addInitScript(({ theme, sampleImages }) => {
        const storageData = {
          "prompt-butler-theme": theme,
          "prompt-butler-tutorial-seen-v1": true,
          "prompt-butler-default-prompts-version": 1,
          "prompt-butler-folders": [],
          "prompt-butler-favorites": [],
          "prompt-butler-overlay-ui-state": { activeTab: "收藏", assetFilter: "all", searchQuery: "", scrollTop: 0, selectedPromptId: null }
        };
        const listeners = [];
        const area = {
          get: async (key) => ({ [key]: storageData[key] }),
          set: async (values) => {
            const changes = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { oldValue: storageData[k], newValue: v }]));
            Object.assign(storageData, values);
            listeners.forEach((fn) => fn(changes, "local"));
          }
        };

        // Simulated Windows native filesystem mirror
        const fsState = {
          rootDir: "C:\\Users\\Demo\\Documents\\Promi灵感收藏集",
          folders: [],
          images: [
            { id: "分镜提示词_01.png", name: "分镜提示词_01.png", folder: "", size: 12000, width: sampleImages[0].width, height: sampleImages[0].height, createdAt: "2026-11-30T00:01:00Z", modifiedAt: "2026-11-30T00:03:00Z", dataUrl: sampleImages[0].dataUrl },
            { id: "光影参考_02.png", name: "光影参考_02.png", folder: "", size: 14000, width: sampleImages[1].width, height: sampleImages[1].height, createdAt: "2026-11-30T00:02:00Z", modifiedAt: "2026-11-30T00:02:00Z", dataUrl: sampleImages[1].dataUrl },
            { id: "构图灵感_03.png", name: "构图灵感_03.png", folder: "", size: 11000, width: sampleImages[2].width, height: sampleImages[2].height, createdAt: "2026-11-30T00:01:00Z", modifiedAt: "2026-11-30T00:01:00Z", dataUrl: sampleImages[2].dataUrl }
          ],
          recycled: [],
          clipboardSeq: 10,
          clipboardHash: "seed-hash",
          pendingClipImage: null
        };
        window.__inspFs = fsState;
        window.__triggerClipboardScreenshot = (hash) => {
          fsState.clipboardSeq += 1;
          fsState.clipboardHash = hash;
          fsState.pendingClipImage = { hash, dataUrl: sampleImages[0].dataUrl, width: 1280, height: 720 };
        };

        window.chrome = {
          storage: {
            local: area,
            session: area,
            onChanged: {
              addListener: (fn) => listeners.push(fn),
              removeListener: (fn) => {
                const i = listeners.indexOf(fn);
                if (i >= 0) listeners.splice(i, 1);
              }
            }
          },
          runtime: {
            id: "testextensionidabcdefghijklmnop",
            getURL: (name) => location.origin + "/" + name,
            sendNativeMessage: async () => ({ ok: false }),
            onMessage: { addListener() {}, removeListener() {} },
            sendMessage: (message, callback) => {
              const p = message.payload || {};
              if (message.type === "inspiration:ping") {
                callback({ ok: true, status: { available: true, version: 2, capabilities: ["fs-sync", "recycle-bin", "clipboard-capture", "folder-picker"], defaultRootDir: fsState.rootDir } });
                return;
              }
              if (message.type === "inspiration:pick-folder") {
                callback({ ok: true, path: fsState.rootDir, cancelled: false });
                return;
              }
              if (message.type === "inspiration:open-folder") {
                callback({ ok: true });
                return;
              }
              if (message.type === "inspiration:list") {
                const folders = fsState.folders.map((name) => ({
                  name,
                  count: fsState.images.filter((img) => img.folder === name).length
                }));
                const images = fsState.images.map(({ dataUrl, ...rest }) => rest);
                callback({ ok: true, rootDir: p.rootDir || fsState.rootDir, folders, images });
                return;
              }
              if (message.type === "inspiration:create-folder") {
                fsState.folders.push(p.folderName);
                callback({ ok: true, folderName: p.folderName });
                return;
              }
              if (message.type === "inspiration:rename-folder") {
                fsState.folders = fsState.folders.map((n) => (n === p.oldName ? p.newName : n));
                fsState.images.forEach((img) => { if (img.folder === p.oldName) img.folder = p.newName; });
                callback({ ok: true, folderName: p.newName });
                return;
              }
              if (message.type === "inspiration:delete-folder") {
                fsState.folders = fsState.folders.filter((n) => n !== p.folderName);
                fsState.images = fsState.images.filter((img) => img.folder !== p.folderName);
                fsState.recycled.push(p.folderName);
                callback({ ok: true, recycled: true });
                return;
              }
              if (message.type === "inspiration:move-images") {
                const moved = [];
                for (const id of p.relativePaths) {
                  const img = fsState.images.find((entry) => entry.id === id);
                  if (img) {
                    img.folder = p.targetFolder;
                    const nextId = p.targetFolder ? `${p.targetFolder}/${img.name}` : img.name;
                    moved.push({ from: id, to: nextId });
                    img.id = nextId;
                  }
                }
                callback({ ok: true, moved });
                return;
              }
              if (message.type === "inspiration:delete-images") {
                let deleted = 0;
                for (const id of p.relativePaths) {
                  const idx = fsState.images.findIndex((entry) => entry.id === id);
                  if (idx >= 0) {
                    fsState.recycled.push(fsState.images[idx].id);
                    fsState.images.splice(idx, 1);
                    deleted++;
                  }
                }
                callback({ ok: true, deleted, recycled: true });
                return;
              }
              if (message.type === "inspiration:thumbnails-batch") {
                const thumbnails = {};
                for (const rel of p.relativePaths || []) {
                  const img = fsState.images.find((entry) => entry.id === rel);
                  if (img) thumbnails[rel] = img.dataUrl;
                }
                callback({ ok: true, thumbnails });
                return;
              }
              if (message.type === "inspiration:thumbnail" || message.type === "inspiration:read-image") {
                const img = fsState.images.find((entry) => entry.id === p.relativePath);
                callback({ ok: true, dataUrl: img?.dataUrl || sampleImages[0].dataUrl, width: img?.width || 640, height: img?.height || 360 });
                return;
              }
              if (message.type === "inspiration:clipboard-check") {
                if (p.seedOnly) {
                  callback({ ok: true, sequence: fsState.clipboardSeq, changed: false, hasImage: false, hash: fsState.clipboardHash });
                  return;
                }
                if (fsState.pendingClipImage && p.lastSequence !== fsState.clipboardSeq) {
                  const clip = fsState.pendingClipImage;
                  if (p.autoCommitRootDir) {
                    const name = `截图_${clip.hash}.png`;
                    const folder = p.autoCommitFolder || "";
                    const item = { id: folder ? `${folder}/${name}` : name, name, folder, size: 9000, width: clip.width, height: clip.height, createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString(), dataUrl: clip.dataUrl };
                    fsState.images.unshift(item);
                    fsState.pendingClipImage = null;
                    callback({ ok: true, sequence: fsState.clipboardSeq, changed: true, hasImage: true, hash: clip.hash, width: clip.width, height: clip.height, committed: true, item, previewDataUrl: clip.dataUrl });
                    return;
                  }
                  callback({ ok: true, sequence: fsState.clipboardSeq, changed: true, hasImage: true, hash: clip.hash, width: clip.width, height: clip.height, committed: false, previewDataUrl: clip.dataUrl });
                  return;
                }
                callback({ ok: true, sequence: fsState.clipboardSeq, changed: false, hasImage: false });
                return;
              }
              if (message.type === "inspiration:clipboard-commit") {
                const name = `截图_${p.hash}.png`;
                const folder = p.folderName || "";
                const item = { id: folder ? `${folder}/${name}` : name, name, folder, size: 9000, width: 1280, height: 720, createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString(), dataUrl: sampleImages[0].dataUrl };
                fsState.images.unshift(item);
                fsState.pendingClipImage = null;
                callback({ ok: true, item, thumbnailUrl: sampleImages[0].dataUrl });
                return;
              }
              callback?.({ ok: true, records: [] });
            }
          }
        };
      }, { theme, sampleImages });

      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));

      await page.goto(`http://127.0.0.1:${server.address().port}/options.html?view=app`);

      // 1. Verify top-level navigation order: 提示词库, 灵感集, 创作, 图像工坊
      const navLabels = await page.locator(".workspace-rubber-navigation button.rubber-segment__item").evaluateAll((els) =>
        els.map((el) => el.textContent.trim())
      );
      assert.deepEqual(navLabels, ["提示词库", "灵感集", "创作", "图像工坊"], "Top nav must have 4 tabs in requested order");

      // 2. Click 灵感集 -> verify first-time local storage setup onboarding
      await page.locator(".workspace-rubber-navigation button.rubber-segment__item", { hasText: "灵感集" }).click();
      await page.getByText("首次使用：设置灵感集存储位置").waitFor();
      await page.getByRole("button", { name: "保存路径并启用" }).click();
      await page.locator(".inspiration-image-grid .inspiration-image-tile").first().waitFor();

      // 3. Create folders 张三 & 李四 and verify folders render pinned above loose images + support drag-to-reorder
      await page.getByRole("button", { name: "新建灵感文件夹" }).click();
      await page.getByLabel("新建灵感文件夹名称").fill("张三");
      await page.getByRole("button", { name: "确认新建灵感文件夹" }).click();
      await page.locator(".inspiration-folders-section").getByText("张三").waitFor();

      await page.getByRole("button", { name: "新建灵感文件夹" }).click();
      await page.getByLabel("新建灵感文件夹名称").fill("李四");
      await page.getByRole("button", { name: "确认新建灵感文件夹" }).click();
      await page.locator(".inspiration-folders-section").getByText("李四").waitFor();

      // Drag 李四 onto 张三 to reorder folders and verify order updates & persists
      const folderArticles = page.locator(".inspiration-folders-section .prompt-folder-grid > article");
      assert.deepEqual(
        await folderArticles.locator(".folder-float__label").allTextContents(),
        ["张三", "李四"]
      );
      await folderArticles.nth(1).dragTo(folderArticles.nth(0));
      await page.waitForFunction(() => {
        const labels = [...document.querySelectorAll(".inspiration-folders-section .folder-float__label")].map((el) => el.textContent.trim());
        return labels[0] === "李四" && labels[1] === "张三";
      });
      // Drag 张三 back to first so downstream assertions still find 张三 as first folder
      await folderArticles.nth(1).dragTo(folderArticles.nth(0));
      await page.waitForFunction(() => {
        const labels = [...document.querySelectorAll(".inspiration-folders-section .folder-float__label")].map((el) => el.textContent.trim());
        return labels[0] === "张三" && labels[1] === "李四";
      });

      const folderAboveImages = await page.evaluate(() => {
        const folderRect = document.querySelector(".inspiration-folders-section").getBoundingClientRect();
        const imagesRect = document.querySelector(".inspiration-images-section").getBoundingClientRect();
        return folderRect.bottom <= imagesRect.top + 4;
      });
      assert(folderAboveImages, "Folders must be pinned above loose images");

      // 4. Verify 1:1 square thumbnails
      const areSquares = await page.locator(".inspiration-image-tile").evaluateAll((tiles) =>
        tiles.length === 3 && tiles.every((tile) => {
          const r = tile.getBoundingClientRect();
          return r.width >= 80 && Math.abs(r.width - r.height) <= 2;
        })
      );
      assert(areSquares, "Loose image thumbnails must render as 1:1 squares");

      // 5. Hover floating preview: hover tile -> preview appears -> move away -> preview retracts
      const firstTile = page.locator(".inspiration-image-tile").first();
      await firstTile.hover();
      await page.locator(".inspiration-hover-preview").waitFor({ state: "visible" });
      if (theme === "light") {
        fs.mkdirSync(path.resolve(__dirname, "../output/playwright"), { recursive: true });
        await page.screenshot({ path: path.resolve(__dirname, "../output/playwright/inspiration-hover-light.png") });
      }
      await page.mouse.move(10, 10);
      await page.locator(".inspiration-hover-preview").waitFor({ state: "hidden" });

      // 6. Batch select 2 images & move into 张三
      await page.getByRole("button", { name: "批量选择图片" }).click();
      await page.locator(".inspiration-tile-trigger").nth(0).click();
      await page.locator(".inspiration-tile-trigger").nth(1).click();
      await page.locator(".inspiration-batch-select").selectOption("张三");
      await page.getByRole("button", { name: "移动", exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll(".inspiration-image-tile").length === 1);
      await page.locator(".inspiration-folders-section").getByText("2 张").waitFor();

      // 7. Mode A (轻确认浮条): simulate new screenshot -> bar appears -> click 收入灵感集
      await page.evaluate(() => window.__triggerClipboardScreenshot("clipA001"));
      const captureBar = page.locator(".clipboard-capture-bar");
      await captureBar.waitFor({ state: "visible" });
      await captureBar.getByRole("button", { name: /收入灵感集/ }).click();
      await captureBar.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.querySelectorAll(".inspiration-image-tile").length === 2);

      // 8. Mode B (连拍自动收图): toggle on -> simulate screenshot -> auto-commits directly!
      await page.locator(".inspiration-capture-switch button", { hasText: "连拍" }).click();
      await page.evaluate(() => window.__triggerClipboardScreenshot("clipB002"));
      await page.waitForFunction(() => document.querySelectorAll(".inspiration-image-tile").length === 3);

      // Capture light & dark screenshots at 460px width
      await page.setViewportSize({ width: 460, height: 860 });
      await page.waitForTimeout(200);
      fs.mkdirSync(path.resolve(__dirname, "../output/playwright"), { recursive: true });
      await page.screenshot({ path: path.resolve(__dirname, `../output/playwright/inspiration-${theme}.png`) });

      // 9. Verify 420px narrow screen top nav fits cleanly
      await page.setViewportSize({ width: 420, height: 860 });
      await page.waitForTimeout(100);
      const navFits = await page.locator(".workspace-rubber-navigation").evaluate((nav) => {
        const navRect = nav.getBoundingClientRect();
        return [...nav.querySelectorAll("button.rubber-segment__item")].every((btn) => {
          const r = btn.getBoundingClientRect();
          return r.left >= navRect.left - 1 && r.right <= navRect.right + 1 && r.height <= 56;
        });
      });
      assert(navFits, `4-tab top nav must fit cleanly on 420px viewport (${theme})`);

      // 10. Open folder 张三 & delete 1 image to Recycle Bin
      await page.locator(".inspiration-folder-card").first().click();
      await page.waitForFunction(() => document.querySelectorAll(".inspiration-image-tile").length === 2);
      await page.locator(".inspiration-image-tile").first().hover();
      await page.locator(".inspiration-tile-delete").first().click();
      await page.waitForFunction(() => document.querySelectorAll(".inspiration-image-tile").length === 1);
      const recycledCount = await page.evaluate(() => window.__inspFs.recycled.length);
      assert.equal(recycledCount, 1, "Deleted image must be routed through Recycle Bin");

      assert.deepEqual(errors, [], `Zero page errors expected (${theme})`);
      await context.close();
    }
    console.log("PASS: 4-tab nav, onboarding, pinned folders, 1:1 grid, hover preview, batch move, Mode A+B screenshot capture & Recycle Bin in light & dark themes");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runSelfContainedInstallerTest() {
  if (process.platform !== "win32") return;
  const { unzipSync, strFromU8 } = require("fflate");
  const result = await esbuild.build({
    stdin: {
      contents: 'export { buildSelfContainedNativeHostCmd, buildSelfContainedNativeHostZip } from "./src/lib/native-host-installer";',
      resolveDir: path.resolve(__dirname, "..")
    },
    plugins: [
      {
        name: "vite-raw",
        setup(build) {
          build.onResolve({ filter: /\?raw$/ }, (args) => ({
            path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, "")),
            namespace: "raw-text"
          }));
          build.onLoad({ filter: /.*/, namespace: "raw-text" }, (args) => ({
            contents: `export default ${JSON.stringify(fs.readFileSync(args.path, "utf8"))};`,
            loader: "js"
          }));
        }
      }
    ],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs"
  });
  const loaded = { exports: {} };
  new Function("module", "exports", "require", result.outputFiles[0].text)(loaded, loaded.exports, require);
  const { buildSelfContainedNativeHostZip } = loaded.exports;

  const fakeExtId = "abcdefghijklmnopabcdefghijklmnop";
  const zipBytes = buildSelfContainedNativeHostZip(fakeExtId);
  const entries = unzipSync(zipBytes);
  assert(entries["Install-Promi-Helper.cmd"], "ZIP must contain Install-Promi-Helper.cmd");
  assert(entries["安装说明.txt"], "ZIP must contain Chinese readme");
  const cmdContent = strFromU8(entries["Install-Promi-Helper.cmd"]);
  assert(/^[\x00-\x7F]+$/.test(cmdContent), "Generated .cmd installer must be pure ASCII for GBK/UTF-8 Windows safety");
  assert(cmdContent.includes(fakeExtId), "Generated .cmd must pre-bind the current extension ID");

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "promi-cmd-中文 [测试]-"));
  const cmdPath = path.join(tempDir, "Install-Promi-Helper.cmd");
  const installDir = path.join(tempDir, "installed");
  const testRegSubKey = `Software\\PromiInstallerTest_${Date.now()}\\Nested\\com.promptbutler.window`;
  try {
    // Seed an existing manifest with another browser's extension ID to verify allowed_origins merge!
    fs.mkdirSync(installDir, { recursive: true });
    const otherExtId = "ponmlkjihgfedcbaponmlkjihgfedcba";
    fs.writeFileSync(
      path.join(installDir, "com.promptbutler.window.json"),
      JSON.stringify({ name: "com.promptbutler.window", allowed_origins: [`chrome-extension://${otherExtId}/`] }),
      "utf8"
    );

    fs.writeFileSync(cmdPath, cmdContent, "ascii");
    execFileSync("cmd.exe", ["/c", cmdPath], {
      env: {
        ...process.env,
        PROMI_INSTALL_DIR_OVERRIDE: installDir,
        PROMI_REG_SUBKEY_OVERRIDE: testRegSubKey,
        PROMI_NO_PAUSE: "1"
      },
      stdio: "pipe"
    });
    const exePath = path.join(installDir, "PromptButler.TopMostHost.exe");
    const manifestPath = path.join(installDir, "com.promptbutler.window.json");
    assert(fs.existsSync(exePath), "Self-contained .cmd must compile and install PromptButler.TopMostHost.exe");
    assert(fs.existsSync(manifestPath), "Self-contained .cmd must generate manifest JSON");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    assert.deepEqual(manifest.allowed_origins, [
      `chrome-extension://${otherExtId}/`,
      `chrome-extension://${fakeExtId}/`
    ], "Installing for a second browser must preserve existing allowed_origins");

    const regVal = execFileSync("powershell.exe", [
      "-NoProfile",
      "-Command",
      `$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('${testRegSubKey}'); try { $k.GetValue('') } finally { if($k){$k.Dispose()} }`
    ]).toString("utf8").trim();
    assert.equal(regVal, manifestPath, "Registry default value must point to the installed manifest JSON");

    const ping = await sendNativeHost(exePath, { type: "inspiration:ping" });
    assert.equal(ping.ok, true);
    assert(ping.capabilities.includes("fs-sync"));
    assert(ping.capabilities.includes("batch-thumbnails"));
    console.log("PASS: Promi-Helper-Installer.zip extracts Install-Promi-Helper.cmd, writes nested HKCU registry key & compiles working v3 native host");
  } finally {
    try {
      const topTestKey = testRegSubKey.split("\\").slice(0, 2).join("\\");
      execFileSync("powershell.exe", [
        "-NoProfile",
        "-Command",
        `[Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree('${topTestKey}', $false)`
      ], { stdio: "ignore" });
    } catch {}
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

(async () => {
  await runUnitChecks();
  await runNativeHostSmokeTest();
  await runSelfContainedInstallerTest();
  await runBrowserChecks();
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
