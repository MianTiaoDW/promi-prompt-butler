// Run with: node scripts/test-step-reordering.cjs (after npm run build; Playwright optional via NODE_PATH).
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

async function runUnitChecks() {
  const result = await esbuild.build({
    stdin: {
      contents: 'export * from "./src/lib/prompt-group";',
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

  const steps = [
    { name: "用MJ生成角色", content: "生成角色2D插画" },
    { name: "image2生图", content: "生成9宫格分镜素描草图", marks: [{ start: 2, end: 5, kind: "bold", light: "#000000", dark: "#ffffff" }] },
    { name: "seedance生成视频", content: "使用seedance 2.0生成视频" }
  ];
  const snapshot = structuredClone(steps);

  assert.deepEqual(api.moveStepUp(steps, 1).map((s) => s.name), ["image2生图", "用MJ生成角色", "seedance生成视频"]);
  assert.deepEqual(api.moveStepUp(steps, 0).map((s) => s.name), ["用MJ生成角色", "image2生图", "seedance生成视频"]);
  assert.deepEqual(api.moveStepDown(steps, 0).map((s) => s.name), ["image2生图", "用MJ生成角色", "seedance生成视频"]);
  assert.deepEqual(api.moveStepDown(steps, 2).map((s) => s.name), ["用MJ生成角色", "image2生图", "seedance生成视频"]);
  assert.deepEqual(api.moveStepToTop(steps, 2).map((s) => s.name), ["seedance生成视频", "用MJ生成角色", "image2生图"]);
  assert.deepEqual(api.reorderGroupSteps(steps, 0, 2).map((s) => s.name), ["image2生图", "seedance生成视频", "用MJ生成角色"]);
  assert.deepEqual(api.reorderGroupSteps(steps, -1, 2), snapshot);
  assert.deepEqual(steps, snapshot, "Reordering helpers must not mutate input array");

  const reorderedGroup = { notes: "分镜流程", steps: api.moveStepToTop(steps, 2) };
  const formatted = api.formatPromptGroup(reorderedGroup);
  assert(formatted.includes("第 1 步 · seedance生成视频"), "Formatted group must renumber pinned step as step 1");
  assert(formatted.includes("第 3 步 · image2生图"), "Formatted group must renumber displaced step as step 3");

  const marks = api.getPromptContentMarks({
    id: "g1",
    title: "测试组",
    content: formatted,
    group: reorderedGroup,
    category: "收藏",
    provider: "chatgpt",
    model: "",
    format: "cnPrompt",
    tags: [],
    createdAt: "2026-11-27"
  });
  assert.equal(marks.length, 1);
  assert.equal(formatted.slice(marks[0].start, marks[0].end), "9宫格", "Marks must stay aligned after step reordering");
  console.log("PASS: step reorder unit checks & mark offset preservation");
}

async function runBrowserChecks() {
  let chromium;
  try {
    ({ chromium } = require("playwright"));
  } catch {
    console.log("SKIP: playwright not found in NODE_PATH; unit checks passed.");
    return;
  }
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
      const context = await browser.newContext({ viewport: { width: 520, height: 920 } });
      await context.addInitScript(({ theme }) => {
        const groupSteps = [
          { name: "用MJ生成角色", content: "用MJ生成角色2D插画，再转3D" },
          {
            name: "image2生图，选择2K（有钱就4K，1k效果不理想）",
            content: "请你根据（参考图1）形象，帮我生成9宫格分镜素描草图。",
            marks: [{ start: 17, end: 20, kind: "bold", light: "#000000", dark: "#ffffff" }]
          },
          { name: "使用seedance 2.0生成视频", content: "使用seedance 2.0生成动态表演视频，保持连贯运镜。" }
        ];
        const initial = {
          "prompt-butler-theme": theme,
          "prompt-butler-tutorial-seen-v1": true,
          "prompt-butler-default-prompts-version": 1,
          "prompt-butler-folders": [],
          "prompt-butler-overlay-ui-state": { activeTab: "收藏", assetFilter: "all", searchQuery: "", scrollTop: 0, selectedPromptId: null },
          "prompt-butler-favorites": [
            {
              id: "group-demo",
              title: "爱狗角色广告动画表演分镜",
              content: "备注：用image2模型直出九宫格分镜，最终生成动画\n\n第 1 步 · 用MJ生成角色\n用MJ生成角色2D插画，再转3D\n\n第 2 步 · image2生图，选择2K（有钱就4K，1k效果不理想）\n请你根据（参考图1）形象，帮我生成9宫格分镜素描草图。\n\n第 3 步 · 使用seedance 2.0生成视频\n使用seedance 2.0生成动态表演视频，保持连贯运镜。",
              group: { notes: "用image2模型直出九宫格分镜，最终生成动画", steps: groupSteps },
              category: "收藏",
              folderIds: [],
              isFavorite: true,
              tags: [],
              source: "user-created",
              createdAt: "2026-11-27",
              provider: "chatgpt",
              model: "",
              format: "cnPrompt"
            },
            {
              id: "single-demo",
              title: "单步提示词组",
              content: "只有一步的内容",
              group: { notes: "", steps: [{ name: "单步标题", content: "只有一步的内容" }] },
              category: "收藏",
              folderIds: [],
              isFavorite: false,
              tags: [],
              source: "user-created",
              createdAt: "2026-11-27",
              provider: "chatgpt",
              model: "",
              format: "cnPrompt"
            }
          ]
        };
        const data = JSON.parse(localStorage.getItem("step_fixture") || JSON.stringify(initial));
        const listeners = [];
        const area = {
          get: async (key) => ({ [key]: data[key] }),
          set: async (values) => {
            const changes = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { oldValue: data[k], newValue: v }]));
            Object.assign(data, values);
            localStorage.setItem("step_fixture", JSON.stringify(data));
            listeners.forEach((fn) => fn(changes, "local"));
          }
        };
        window.fixtureData = data;
        window.chrome = {
          storage: {
            local: area,
            session: area,
            onChanged: {
              addListener: (fn) => listeners.push(fn),
              removeListener: (fn) => {
                const idx = listeners.indexOf(fn);
                if (idx >= 0) listeners.splice(idx, 1);
              }
            }
          },
          runtime: {
            getURL: (name) => location.origin + "/" + name,
            sendNativeMessage: async () => ({ ok: false }),
            onMessage: { addListener() {}, removeListener() {} },
            sendMessage: (message, callback) => {
              if (message.type === "storage:merge-collection") {
                const { key, after } = message.payload;
                void area.set({ [key]: after }).then(() => callback({ ok: true, records: after }));
                return;
              }
              callback?.({ ok: true, records: [], assets: [], images: [] });
            }
          }
        };
      }, { theme });

      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));

      await page.goto(`http://127.0.0.1:${server.address().port}/options.html?view=app`);
      await page.locator(".prompt-card-open", { hasText: "爱狗角色广告动画表演分镜" }).click();

      const modal = page.getByRole("dialog");
      await modal.waitFor();

      const readStepSummary = () =>
        modal.locator(".step-card").evaluateAll((cards) =>
          cards.map((card) => ({
            badge: card.querySelector(".step-order-badge")?.getAttribute("data-step-number"),
            badgeText: card.querySelector(".step-order-badge-num")?.textContent?.trim(),
            title: card.querySelector(".step-title-text")?.textContent?.trim(),
            radius: getComputedStyle(card.querySelector(".step-order-badge")).borderRadius
          }))
        );

      const initialSummary = await readStepSummary();
      assert.deepEqual(initialSummary.map((s) => s.badge), ["1", "2", "3"]);
      assert.deepEqual(initialSummary.map((s) => s.badgeText), ["1", "2", "3"]);
      assert.deepEqual(initialSummary.map((s) => s.title), [
        "用MJ生成角色",
        "image2生图，选择2K（有钱就4K，1k效果不理想）",
        "使用seedance 2.0生成视频"
      ]);
      assert(initialSummary.every((s) => parseFloat(s.radius) >= 999), "Step badge must be circular");

      // Check boundary disabled states
      assert.equal(await modal.getByRole("button", { name: "置顶第 1 步" }).isDisabled(), true);
      assert.equal(await modal.getByRole("button", { name: "上移第 1 步" }).isDisabled(), true);
      assert.equal(await modal.getByRole("button", { name: "下移第 1 步" }).isDisabled(), false);
      assert.equal(await modal.getByRole("button", { name: "下移第 3 步" }).isDisabled(), true);
      assert.equal(await modal.getByRole("button", { name: "置顶第 3 步" }).isDisabled(), false);

      // Move step 2 up -> becomes step 1
      await modal.getByRole("button", { name: "上移第 2 步" }).click();
      await page.waitForFunction(() => window.fixtureData["prompt-butler-favorites"][0].group.steps[0].name.startsWith("image2"));
      const afterMoveUp = await readStepSummary();
      assert.deepEqual(afterMoveUp.map((s) => s.badge), ["1", "2", "3"]);
      assert.equal(afterMoveUp[0].title, "image2生图，选择2K（有钱就4K，1k效果不理想）");
      assert.equal(afterMoveUp[1].title, "用MJ生成角色");
      assert.deepEqual(
        await page.evaluate(() => window.fixtureData["prompt-butler-favorites"][0].group.steps[0].marks),
        [{ start: 17, end: 20, kind: "bold", light: "#000000", dark: "#ffffff" }],
        "Marks must follow the moved step"
      );

      // Move step 1 down -> restores step 1 to original
      await modal.getByRole("button", { name: "下移第 1 步" }).click();
      await page.waitForFunction(() => window.fixtureData["prompt-butler-favorites"][0].group.steps[0].name === "用MJ生成角色");

      // Pin step 3 to top -> becomes step 1
      await modal.getByRole("button", { name: "置顶第 3 步" }).click();
      await page.waitForFunction(() => window.fixtureData["prompt-butler-favorites"][0].group.steps[0].name === "使用seedance 2.0生成视频");
      const afterPin = await readStepSummary();
      assert.deepEqual(afterPin.map((s) => s.badge), ["1", "2", "3"]);
      assert.deepEqual(afterPin.map((s) => s.title), [
        "使用seedance 2.0生成视频",
        "用MJ生成角色",
        "image2生图，选择2K（有钱就4K，1k效果不理想）"
      ]);
      const formattedContent = await page.evaluate(() => window.fixtureData["prompt-butler-favorites"][0].content);
      assert(formattedContent.includes("第 1 步 · 使用seedance 2.0生成视频"), "Persisted content must auto-renumber steps");

      // Capture visual screenshot at 460px width (matching extension modal size)
      await page.setViewportSize({ width: 460, height: 860 });
      await page.waitForTimeout(350);
      fs.mkdirSync(path.resolve(__dirname, "../output/playwright"), { recursive: true });
      await page.screenshot({ path: path.resolve(__dirname, `../output/playwright/step-reorder-${theme}.png`) });

      // Check narrow viewport 420px layout bounds (no button overflow & toolbar at bottom-right)
      await page.setViewportSize({ width: 420, height: 860 });
      await page.waitForTimeout(150);
      const fitsNarrow = await modal.locator(".step-card").evaluateAll((cards) =>
        cards.every((card) => {
          const cardRect = card.getBoundingClientRect();
          const headerRect = card.querySelector(".step-card-header").getBoundingClientRect();
          const toolbarRect = card.querySelector(".step-toolbar").getBoundingClientRect();
          const atBottomRight =
            toolbarRect.top >= headerRect.bottom - 1 &&
            toolbarRect.right >= cardRect.right - 24 &&
            toolbarRect.height <= 36;
          return (
            atBottomRight &&
            [...card.querySelectorAll("button")].every((btn) => {
              const r = btn.getBoundingClientRect();
              return r.left >= cardRect.left - 1 && r.right <= cardRect.right + 1;
            })
          );
        })
      );
      assert(fitsNarrow, `All step controls must fit cleanly at bottom-right inside 420px narrow modal (${theme})`);

      // Keyboard reorder on drag handle: Home on step 2 moves it to top
      const secondDragHandle = modal.getByRole("button", { name: "拖动调整第 2 步顺序" });
      await secondDragHandle.focus();
      await page.keyboard.press("Home");
      await page.waitForFunction(() => window.fixtureData["prompt-butler-favorites"][0].group.steps[0].name === "用MJ生成角色");

      // Reload persistence check
      await modal.getByRole("button", { name: "关闭预览" }).click();
      await page.reload();
      await page.locator(".prompt-card-open", { hasText: "爱狗角色广告动画表演分镜" }).click();
      await modal.waitFor();
      const afterReload = await readStepSummary();
      assert.deepEqual(afterReload.map((s) => s.title), [
        "用MJ生成角色",
        "使用seedance 2.0生成视频",
        "image2生图，选择2K（有钱就4K，1k效果不理想）"
      ]);

      // Group edit dialog check: open full editor, pin step 3 to top, save
      await modal.getByRole("button", { name: "编辑", exact: true }).click();
      const editorDialog = page.getByRole("dialog", { name: "新建提示词组" });
      await editorDialog.waitFor();
      assert.equal(await editorDialog.locator(".step-order-badge").count(), 3);
      await editorDialog.getByRole("button", { name: "置顶第 3 步" }).click();
      await editorDialog.getByRole("button", { name: "保存提示词组" }).click();
      await page.waitForFunction(() => window.fixtureData["prompt-butler-favorites"][0].group.steps[0].name.startsWith("image2"));

      // Close preview and check single-step group hides reorder group
      await modal.getByRole("button", { name: "关闭预览" }).click();
      await page.locator(".prompt-card-open", { hasText: "单步提示词组" }).click();
      await modal.waitFor();
      assert.equal(await modal.locator(".step-order-badge").count(), 1);
      assert.equal(await modal.locator(".step-reorder-group").count(), 0, "Single-step group should not clutter header with reorder buttons");

      assert.deepEqual(errors, [], `No page errors expected (${theme})`);
      await context.close();
    }
    console.log("PASS: circled step badges, pin/up/down/keyboard reordering, edit dialog sorting, reload persistence, and 420px bounds in light & dark themes");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

(async () => {
  await runUnitChecks();
  await runBrowserChecks();
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
