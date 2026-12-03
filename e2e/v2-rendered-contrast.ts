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
 * Functional contours use an expanded stable viewport clip. Black/white masks
 * identify each stroke and the nearest unpainted pixel on both sides. A probe
 * without a full set of four side witnesses fails closed.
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
  const contour = kind === "border" || kind === "outline";
  const capture = async (css?: string) => {
    if (!contour) return (await element.screenshot({animations: "disabled", scale: "css", style: css})).toString("base64");
    if (!clip) throw Error("Missing expanded contour clip");
    // Prevent silent cropping or drift between the mask captures.
    const box = await element.boundingBox();
    if (!box || !originalBox || ["x","y","width","height"].some(key => {
      const field=key as keyof typeof box;
      return Math.abs(box[field]-originalBox[field])>0.1;
    })) throw Error("Contour clip changed during measurement");
    return (await page.screenshot({clip, animations:"disabled", scale:"css", style:css})).toString("base64");
  };
  let clip: {x:number;y:number;width:number;height:number}|undefined;
  let originalBox: {x:number;y:number;width:number;height:number}|null = null;
  try {
    if (contour) {
      await element.evaluate(el=>el.scrollIntoView({block:"center",inline:"center",behavior:"instant"}));
      await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      originalBox=await element.boundingBox();
      const viewport=page.viewportSize();
      if (!originalBox||!viewport) throw Error("Contour has no measurable viewport box");
      const margin=4;
      const x=Math.floor(originalBox.x)-margin,y=Math.floor(originalBox.y)-margin;
      const right=Math.ceil(originalBox.x+originalBox.width)+margin;
      const bottom=Math.ceil(originalBox.y+originalBox.height)+margin;
      if(x<0||y<0||right>viewport.width||bottom>viewport.height)throw Error("Expanded contour clip is outside viewport");
      clip={x,y,width:right-x,height:bottom-y};
    }
    const original = await capture();
    const background = await capture(style("transparent"));
    const black = await capture(style("#000"));
    const white = await capture(style("#fff"));
    const gradient = kind === "gradient"
      ? await capture(selector + "{background-clip:border-box!important;-webkit-background-clip:border-box!important;color:transparent!important;-webkit-text-fill-color:transparent!important;}")
      : null;
    const measured = await page.evaluate(async ({original, background, black, white, gradient, contour}) => {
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
      // Measure normal crossings of the painted contour. On each scanline the
      // first/last connected mask run represent the opposing sides. Sample the
      // nearest unchanged neighbor on either side of the entire antialiased
      // run, never the erased border pixel (which may reveal only inside fill).
      let insideMinimum: number | null = null, outsideMinimum: number | null = null;
      const sideCounts=[0,0,0,0]; // left, right, top, bottom
      if(contour && count>0) {
        const mask=(p:number)=>Math.max(...[0,1,2].map(c=>hi.pixels[p*4+c]-lo.pixels[p*4+c]));
        const core=(p:number)=>[0,1,2].every(c=>hi.pixels[p*4+c]-lo.pixels[p*4+c]>=250);
        const ratio=(a:number,b:number)=>(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
        const scan=(vertical:boolean)=>{
          const length=vertical?fg.height:fg.width;
          const lines=vertical?fg.width:fg.height;
          const at=(line:number,pos:number)=>vertical?pos*fg.width+line:line*fg.width+pos;
          for(let line=0;line<lines;line++){
            const runs:Array<{start:number;end:number}>=[];
            let pos=0;
            while(pos<length){
              if(mask(at(line,pos))<=5){pos++;continue;}
              const start=pos;
              while(pos+1<length&&mask(at(line,pos+1))>5)pos++;
              runs.push({start,end:pos++});
            }
            // Tangential rows have one continuous run and cannot distinguish
            // inside and outside. Crossing rows must exhibit two separate
            // stroke runs, each with adjacent unpainted pixels.
            if(runs.length<2)continue;
            for(const far of [false,true]){
              const run=far?runs[runs.length-1]:runs[0];
              const outside=far?run.end+1:run.start-1;
              const inside=far?run.start-1:run.end+1;
              if(outside<0||outside>=length||inside<0||inside>=length)continue;
              for(let k=run.start;k<=run.end;k++){
                const index=at(line,k);
                if(!core(index))continue;
                const ink=lum(fg.pixels,index*4);
                const inner=ratio(ink,lum(fg.pixels,at(line,inside)*4));
                const outer=ratio(ink,lum(fg.pixels,at(line,outside)*4));
                insideMinimum=Math.min(insideMinimum??Infinity,inner);
                outsideMinimum=Math.min(outsideMinimum??Infinity,outer);
                sideCounts[(vertical?2:0)+(far?1:0)]++;
              }
            }
          }
        };
        scan(false);scan(true);
        if(insideMinimum===null||outsideMinimum===null||sideCounts.some(n=>n===0))
          throw Error("Missing inside/outside contour witness on one or more sides");
        minimum=Math.min(minimum,insideMinimum,outsideMinimum);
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
      return {count, minimum, xMin, xMax, width:fg.width, gradientMinimum, gradientPixels, insideMinimum, outsideMinimum, sideCounts};
    }, {original, background, black, white, gradient, contour});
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
