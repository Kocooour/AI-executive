import type { Locator, Page } from "@playwright/test";

type Kind = "text" | "gradient" | "outline" | "border";

/**
 * Pixel witness on a real rendered element, not a reconstruction of CSS colors.
 * Four identical locator screenshots: original, paint removed, black mask,
 * white mask. Only near-opaque glyph/stroke pixels (>=98% mask coverage) enter
 * the measurement; antialiased edge pixels are not WCAG foreground colors.
 * For gradients a fifth screenshot exposes the actual gradient across the title
 * box, then compares every rendered pixel with the corresponding backdrop.
 * This catches weak intermediate stops even in whitespace between glyphs.
 * All coordinates use CSS pixels and the same clip. A zero-pixel probe fails.
 * The mask styles are screenshot-only and never change persistent state.
 */
export async function renderedContrast(page: Page, element: Locator, required: number, kind: Kind) {
  await element.scrollIntoViewIfNeeded();
  await page.evaluate(async () => { await document.fonts.ready; });
  const marker = "data-v2-rendered-contrast";
  const old = await element.getAttribute(marker);
  await element.evaluate((el, name) => el.setAttribute(name, ""), marker);
  const selector = "[" + marker + "]";
  const property = kind === "border" ? "border-color" : "color";
  const target = kind === "outline" ? selector + "::before" : selector;
  const style = (paint: string) => target + "{" + property + ":" + paint + "!important;" +
    (kind === "gradient" ? "background-image:none!important;-webkit-text-fill-color:" + paint + "!important;" : "") +
    (kind === "text" ? "text-shadow:none!important;-webkit-text-fill-color:" + paint + "!important;" : "") + "}";
  const capture = async (css?: string) =>
    (await element.screenshot({animations: "disabled", scale: "css", style: css})).toString("base64");
  try {
    const original = await capture();
    const background = await capture(style("transparent"));
    const black = await capture(style("#000"));
    const white = await capture(style("#fff"));
    const gradient = kind === "gradient"
      ? await capture(selector + "{background-clip:border-box!important;-webkit-background-clip:border-box!important;color:transparent!important;-webkit-text-fill-color:transparent!important;}")
      : null;
    const measured = await page.evaluate(async ({original, background, black, white, gradient}) => {
      async function decode(data: string) {
        const image = new Image();
        image.src = "data:image/png;base64," + data;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error("canvas unavailable");
        ctx.drawImage(image, 0, 0);
        return {width: canvas.width, height: canvas.height,
          pixels: ctx.getImageData(0, 0, canvas.width, canvas.height).data};
      }
      const [fg, bg, lo, hi] = await Promise.all([original, background, black, white].map(decode));
      for (const image of [bg, lo, hi])
        if (image.width !== fg.width || image.height !== fg.height) throw Error("pixel clip changed during measurement");
      const linear = (v: number) => {const x=v/255; return x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4;};
      const lum = (p: Uint8ClampedArray, i: number) =>
        0.2126*linear(p[i])+0.7152*linear(p[i+1])+0.0722*linear(p[i+2]);
      let count=0, minimum=Infinity, xMin=fg.width, xMax=-1;
      for (let i=0; i<fg.pixels.length; i+=4) {
        if ([0,1,2].some(c => hi.pixels[i+c]-lo.pixels[i+c]<250)) continue;
        const a=lum(fg.pixels,i), b=lum(bg.pixels,i);
        minimum=Math.min(minimum,(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05));
        const x=(i/4)%fg.width;
        xMin=Math.min(xMin,x);xMax=Math.max(xMax,x);
        count++;
      }
      let gradientMinimum: number | null = null;
      let gradientPixels=0;
      if (gradient !== null) {
        const full=await decode(gradient);
        if (full.width!==fg.width||full.height!==fg.height) throw Error("Gradient clip changed during measurement");
        gradientMinimum=Infinity;
        for(let i=0;i<full.pixels.length;i+=4) {
          const a=lum(full.pixels,i), b=lum(bg.pixels,i);
          gradientMinimum=Math.min(gradientMinimum,(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05));
          gradientPixels++;
        }
        minimum=Math.min(minimum,gradientMinimum);
      }
      return {count, minimum, xMin, xMax, width:fg.width, gradientMinimum, gradientPixels};
    }, {original, background, black, white, gradient});
    if (measured.count === 0 || !Number.isFinite(measured.minimum)) throw Error("No opaque rendered " + kind + " pixels");
    if (kind === "gradient" && (measured.gradientPixels < measured.width || measured.gradientMinimum === null || !Number.isFinite(measured.gradientMinimum)))
      throw Error("Missing full-length rendered gradient witness");
    return {kind, required, ...measured};
  } finally {
    await element.evaluate((el, {marker, old}) => {
      if (old===null) el.removeAttribute(marker); else el.setAttribute(marker,old);
    }, {marker,old});
  }
}
