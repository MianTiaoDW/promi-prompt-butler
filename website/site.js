const captions = {
  lib: "按关键词查找，点一下复制。多步提示词也可以拖动排序。",
  inspo: "把图片拖进灵感集，用文件夹整理。悬停就能预览原图比例。",
  write: "写下想法，添加最多 8 张参考图，选择工作流与模型生成提示词。",
  image: "带入提示词，选择比例、分辨率和张数。生成图片自动留在本地创作历史。",
  dark: "深夜整理素材时，切换到深色外观，也可以跟随系统。"
};
const choices = document.querySelectorAll(".choices button");
const screenLink = document.querySelector(".screen");
const preview = screenLink.querySelector("img");
for (const button of choices) {
  button.addEventListener("click", () => {
    const key = button.dataset.shot;
    for (const item of choices) item.setAttribute("aria-pressed", String(item === button));
    document.querySelector("#caption").textContent = captions[key];
    preview.alt = "放大查看" + button.textContent + "截图";
    preview.src = screenLink.href = key + ".png";
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      preview.animate([{opacity: .6, transform: "translateY(5px)"}, {opacity: 1, transform: "none"}], {duration: 240, easing: "ease-out"});
    }
  });
}
