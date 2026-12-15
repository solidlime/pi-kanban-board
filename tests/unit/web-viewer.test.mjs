// The viewer's only real decision is "which box does this file deserve": the client never sees a
// mime for a deliverable (only the ref's extension), and the server's EXT_MIME is the same table.
// The dialog wiring itself needs a DOM, so what a test can pin is the wiring's shape.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "./_load.mjs";

const { kindOf, openHref } = await import("../../web/src/viewer.ts");

test("an extension picks the box: image / video / pdf / markdown / html / other", () => {
  for (const n of ["a.png", "a.JPG", "a.jpeg", "a.gif", "a.webp"]) assert.equal(kindOf(n), "image", n);
  // #53: the review thumbnails once kept their own table (m4v/ogv); one table now serves both.
  for (const n of ["clip.mp4", "clip.webm", "clip.mov", "clip.m4v", "clip.ogv"]) assert.equal(kindOf(n), "video", n);
  assert.equal(kindOf("doc.pdf"), "pdf");
  assert.equal(kindOf("notes.md"), "markdown");
  assert.equal(kindOf("notes.markdown"), "markdown");
  assert.equal(kindOf("notes.txt"), "markdown", "sendFileView renders text/* as the same article");
  assert.equal(kindOf("data.csv"), "markdown");
  assert.equal(kindOf("page.html"), "html");
  assert.equal(kindOf("page.htm"), "html", "an .htm page must not land in the markdown article");
  for (const n of ["pack.zip", "blob", ""]) assert.equal(kindOf(n), "other", n);
});

test("an attachment's stored mime outranks its name (the bytes are sniffed on upload)", () => {
  assert.equal(kindOf("photo", "image/png"), "image");
  assert.equal(kindOf("photo.bin", "video/mp4"), "video");
  assert.equal(kindOf("x", "application/pdf"), "pdf");
  assert.equal(kindOf("x", "text/html; charset=utf-8"), "html");
  assert.equal(kindOf("x", "application/zip"), "other");
});

const here = path.dirname(fileURLToPath(import.meta.url));
const read = f => readFileSync(path.resolve(here, "../../web/src", f), "utf8");
const viewer = read("viewer.ts");
const detail = read("detail.ts");

test("every close path exists: Esc, the ✕ button and a backdrop click", () => {
  assert.match(viewer, /addEventListener\('cancel'/);
  assert.match(viewer, /if \(ev\.target === dlg\) close\(\)/, "a click on the dialog itself is the backdrop");
  assert.match(viewer, /closeBtn\.addEventListener\('click', close\)/);
});

test("closing empties the body so a video cannot keep playing behind the dialog", () => {
  assert.match(viewer, /function reset\(\)[\s\S]*?body\.replaceChildren\(\)/);
  assert.match(viewer, /dlg\.addEventListener\('close', reset\)/, "the native close (Esc) must reset too");
});

test("arrows step the list; every other key stops at the dialog", () => {
  assert.match(viewer, /ev\.key === 'ArrowLeft'[\s\S]*?show\(at - 1\)/);
  assert.match(viewer, /ev\.key === 'ArrowRight'[\s\S]*?show\(at \+ 1\)/);
  assert.match(viewer, /ev\.stopPropagation\(\)/,
    "keys.ts listens on document: a modal owns every key while it is up, as v1's lightbox did");
  assert.doesNotMatch(viewer, /from '\.\/detail\.js'/, "viewer must not import detail.ts");
});

test("the counter is 1-based over the list, and hidden when there is nothing to step through", () => {
  assert.match(viewer, /count\.textContent = list\.length > 1 \? `\$\{at \+ 1\} \/ \$\{list\.length\}` : ''/);
});

test("html and markdown are sandboxed; a pdf is not", () => {
  assert.match(viewer, /if \(kind === 'html'\) fr\.setAttribute\('sandbox', 'allow-scripts allow-forms allow-popups'\)/);
  assert.match(viewer, /if \(kind === 'markdown'\) fr\.setAttribute\('sandbox', ''\)/);
  // v1 #91: the pdf plugin does not paint inside a sandboxed frame, so the pdf branch gets none.
  const sandboxAttrs = [...viewer.matchAll(/setAttribute\('sandbox'/g)].length;
  assert.equal(sandboxAttrs, 2, 'exactly the html and markdown frames carry a sandbox');
});

// #58: the box a kind gets is not the viewer's private business any more — the deliverable dialog
// paints the same box in its preview. One flag decides whether a video starts by itself.
test("the viewer's box is shared with the deliverable dialog's preview", () => {
  assert.match(viewer, /export function mediaBox\(item: ViewerItem, autoplay = true\): HTMLElement \{/);
  assert.match(viewer, /body\.replaceChildren\(mediaBox\(item\)\)/, "the viewer keeps no second copy");
  assert.match(viewer, /vid\.autoplay = autoplay;/, "the preview passes false and stays still");
});

const item = (name, mime) => ({ title: name, name, mime, fileSrc: "/file/1", viewSrc: "/view/1" });

test("別タブで開く先: html/md/pdf は viewSrc、それ以外は fileSrc", () => {
  // html は viewSrc でなければならない: /file は CSP 無しで同オリジンの text/html を返すため、
  // 信頼できないアップロードのスクリプトがこのオリジンで走る。
  assert.equal(openHref(item("notes.md")), "/view/1");
  assert.equal(openHref(item("page.html")), "/view/1");
  assert.equal(openHref(item("doc.pdf")), "/view/1");
  for (const n of ["a.png", "clip.mp4", "pack.zip"]) assert.equal(openHref(item(n)), "/file/1", n);
  assert.equal(openHref(item("x", "text/html; charset=utf-8")), "/view/1", "mime beats the name");
  assert.equal(openHref(item("photo.bin", "video/mp4")), "/file/1");
});

test("ヘッダのリンクは新しいタブで開き、show が href を追う", () => {
  assert.match(viewer, /target = '_blank'/);
  assert.match(viewer, /rel = 'noopener noreferrer'/);
  assert.match(viewer, /openLink\.href = openHref\(item\)/);
  assert.match(viewer, /function reset\(\)[\s\S]*?openLink\.removeAttribute\('href'\)/,
    "a closed viewer must not keep pointing at a gone item");
});

test("the deliverable list and the image thumbnails both go through the viewer", () => {
  assert.match(detail, /viewer\.open\(/, "detail.ts opens the viewer directly, no handler");
  assert.match(detail, /if \(d\.ref\)[\s\S]{0,400}viewer\.open\(/, 'a ref is what makes a deliverable viewable');
  assert.match(detail, /if \(onOpen\) img\.addEventListener\('click', onOpen\)/, "an image thumbnail is clickable");
  assert.match(detail, /atList\.append\(thumb\(a, card\.projectId,[\s\S]{0,300}openAtt\(a\)\)/,
    "the card's thumbnails share the viewer, each with its own strip");
});

// #54: 縦長動画は枠の中に収める。高さの予算はヘッダ（.v-h、モバイルの 44px 則で最大 ~54px）と
// 枠線を引いた残り。絵は contain で、枠と比率がずれても切らない。
test("縦長動画のビューア: 高さの予算にヘッダを含め、絵は contain", () => {
  const styles = read("styles.css");
  const media = styles.match(/\.v-media\{[^}]*\}/)?.[0] ?? "";
  assert.match(media, /object-fit:contain/, "枠と比率がずれても絵を切らない");
  assert.match(media, /width:auto/, "縦動画を横に広げない");
  assert.match(media, /max-width:100%/, "横動画は枠の幅で止まる");
  assert.match(media, /max-height:calc\(100vh - 106px\);max-height:calc\(100dvh - 106px\)/, "ヘッダ分を引いた高さで止める（dvh 基準）");
  assert.match(styles, /\.v-body\{[^}]*flex:1;min-height:min\(36vh,240px\);overflow:auto/,
    "本文は dialog の残り高さを取り、自然サイズ 0 の媒体（読込中・404・メタデータ未取得）でも帯に潰れない");
  assert.match(styles, /\.viewer\{[^}]*max-height:calc\(100dvh - 16px\)/, "ダイアログ自体が実効ビューポートで頭打ち");
});
