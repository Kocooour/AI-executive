import type { Locator, Page, TestInfo } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Retain synthetic diagnostics even when the passing test has no trace/report. */
export async function persistV2Evidence(info: TestInfo, name: string, data: {body: Buffer|string; contentType: "image/png"|"application/json"}, attach=true) {
  const output=info.outputPath(name+(data.contentType==="image/png"?".png":".json"));
  await mkdir(dirname(output),{recursive:true});
  await writeFile(output,data.body);
  if(attach) await info.attach(name,{path:output,contentType:data.contentType});
}


type Kind = "text" | "gradient" | "outline" | "border" | "focus" | "placeholder" | "fill";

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
 * Layout/clip coordinates remain CSS pixels; capture uses native device pixels.
 * High-DPI rasterization provides opaque cores even on thin glyphs and 1px
 * strokes without enlarging the CSS element or relaxing the 98% mask gate.
 * A zero-pixel probe or missing contour side still fails.
 * Filled symbols use the same opaque-mask threshold against the actual
 * backdrop revealed by removing both fill and border. The independent check
 * witness measures its ink against the unchanged fill.
 * The mask styles are screenshot-only and never change persistent state.
 */
export async function renderedContrast(page: Page, element: Locator, required: number, kind: Kind, evidence?: TestInfo, subject?: string) {
  await element.scrollIntoViewIfNeeded();
  await page.evaluate(async () => { await document.fonts.ready; });
  const marker = "data-v2-rendered-contrast";
  const old = await element.getAttribute(marker);
  await element.evaluate((el, name) => el.setAttribute(name, ""), marker);
  // Match only the marked element; ID specificity defeats existing active-state
  // !important rules without changing the app's original screenshot.
  const selector = ":is(#v2-witness-unused-id,[" + marker + "])";
  const property = kind === "fill" ? "background-color" : kind === "border" ? "border-color" : kind === "focus" ? "outline-color" : "color";
  const target = kind === "outline" ? selector + "::before" : kind === "placeholder" ? selector + "::placeholder" : selector;
  const style = (paint: string) => target + "{" + property + ":" + paint + "!important;" +
    (kind === "fill" ? "border-color:" + paint + "!important;background-image:none!important;" : "") +
    (kind === "gradient" ? "background-image:none!important;-webkit-text-fill-color:" + paint + "!important;" : "") +
    (kind === "text" || kind === "placeholder" ? "text-shadow:none!important;-webkit-text-fill-color:" + paint + "!important;" : "") + "}";
  const contour = kind === "border" || kind === "outline" || kind === "focus";
  const fixedClip = contour || kind === "gradient";
  const devicePixelRatio=await page.evaluate(()=>window.devicePixelRatio);
  const layers: Record<string,string>={};
  // Text witnesses measure readable text only. Decorative aria-hidden glyphs
  // (e.g. coloured navigation icons) inherit the mask fill and would otherwise
  // be measured as text; hide them identically in every layer.
  const decorative = kind === "fill" ? selector + "::after{visibility:hidden!important;}" :
    kind === "text" || kind === "placeholder" ? selector + " [aria-hidden=\"true\"]{visibility:hidden!important;}" : "";
  const capture = async (extra?: string) => {
    const css = decorative + (extra ?? "") || undefined;
    if (!fixedClip) return (await element.screenshot({animations: "disabled", scale: "device", style: css})).toString("base64");
    if (!clip) throw Error("Missing fixed pixel clip");
    // Prevent silent cropping or drift between the mask captures.
    const box = await element.boundingBox();
    const reference = originalBox;
    if (!box || !reference || (["x","y","width","height"] as const).some(field =>
      Math.abs(box[field]-reference[field])>0.1
    )) throw Error("Pixel clip changed during measurement");
    const scroll=await page.evaluate(()=>({x:window.scrollX,y:window.scrollY}));
    if (!originalScroll||scroll.x!==originalScroll.x||scroll.y!==originalScroll.y) throw Error("Viewport scroll changed during measurement");
    return (await page.screenshot({clip, animations:"disabled", scale:"device", style:css})).toString("base64");
  };
  let clip: {x:number;y:number;width:number;height:number}|undefined;
  let originalBox: {x:number;y:number;width:number;height:number}|null = null;
  let originalScroll: {x:number;y:number}|null = null;
  const saveFailedProbe=async(error:string)=>{
    if(!evidence||!subject)return;
    const prefix="failed-"+subject.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/-$/,"");
    for(const [name,data] of Object.entries(layers))
      await persistV2Evidence(evidence,prefix+"-"+name,{body:Buffer.from(data,"base64"),contentType:"image/png"});
    const css=await element.evaluate(el=>{
      const s=getComputedStyle(el);
      return {color:s.color,font:s.font,borderWidth:s.borderWidth,borderColor:s.borderColor,
        outline:s.outline,background:s.background,opacity:s.opacity};
    }).catch(()=>null);
    await persistV2Evidence(evidence,prefix+"-geometry",{body:JSON.stringify({subject,kind,required,error,devicePixelRatio,clip,originalBox,originalScroll,css},null,2),contentType:"application/json"});
  };
  try {
    // Every probe is centred: a sticky top bar or bottom navigation must never
    // cover the measured element (that would sample the overlay instead).
    await element.evaluate(el=>el.scrollIntoView({block:"center",inline:"center",behavior:"instant"}));
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const occluder=await element.evaluate(el=>{
      const r=el.getBoundingClientRect();
      const points=[[0.5,0.5],[0.15,0.5],[0.85,0.5]].map(([fx,fy])=>[r.left+r.width*fx,r.top+r.height*fy]);
      for(const [x,y] of points){
        const hit=document.elementFromPoint(x,y);
        if(hit&&hit!==el&&!el.contains(hit)&&!hit.contains(el))
          return (hit.tagName+"."+String(hit.className||"")).slice(0,80);
      }
      return null;
    });
    if(occluder) throw Error("Measured element is covered by another element: "+occluder);
    if (fixedClip) {
      originalBox=await element.boundingBox();
      originalScroll=await page.evaluate(()=>({x:window.scrollX,y:window.scrollY}));
      const viewport=page.viewportSize();
      if (!originalBox||!viewport) throw Error("Contour has no measurable viewport box");
      // Contours need both neighboring surfaces. Gradients have no contour:
      // sample every complete CSS pixel INSIDE the actual title box, rather
      // than rounding outward into unrelated unpainted background pixels.
      const margin=kind==="focus"?8:4;
      if(kind==="focus" && !await element.evaluate(el=>el.matches(":focus-visible") &&
        getComputedStyle(el).outlineStyle!=="none" && parseFloat(getComputedStyle(el).outlineWidth)>0))
        throw Error("No visible keyboard focus outline");
      const x=contour?Math.floor(originalBox.x)-margin:Math.ceil(originalBox.x);
      const y=contour?Math.floor(originalBox.y)-margin:Math.ceil(originalBox.y);
      const right=contour?Math.ceil(originalBox.x+originalBox.width)+margin:Math.floor(originalBox.x+originalBox.width);
      const bottom=contour?Math.ceil(originalBox.y+originalBox.height)+margin:Math.floor(originalBox.y+originalBox.height);
      if(x<0||y<0||right>viewport.width||bottom>viewport.height||right<=x||bottom<=y)throw Error("Fixed pixel clip is outside viewport or empty");
      clip={x,y,width:right-x,height:bottom-y};
    }
    const original = layers.original=await capture();
    const background = layers.background=await capture(style("transparent"));
    const black = layers["black-mask"]=await capture(style("#000"));
    const white = layers["white-mask"]=await capture(style("#fff"));
    const gradient = kind === "gradient"
      ? await capture(selector + "{background-clip:border-box!important;-webkit-background-clip:border-box!important;color:transparent!important;-webkit-text-fill-color:transparent!important;}")
      : null;
    if(gradient!==null) layers["full-gradient"]=gradient;
    // Persist raw layers on synthetic acceptance runs for diagnosis.
    if (kind === "gradient" && evidence) {
      for (const [name,data] of [["original",original],["background",background],["black-mask",black],["white-mask",white],["full-gradient",gradient]] as const) {
        if(data!==null) await persistV2Evidence(evidence,"gradient-"+name,{body:Buffer.from(data,"base64"),contentType:"image/png"});
      }
      await persistV2Evidence(evidence,"gradient-geometry",{body:JSON.stringify({clip,originalBox,originalScroll,devicePixelRatio,css:await element.evaluate(el=>{
        const s=getComputedStyle(el);return {backgroundImage:s.backgroundImage,backgroundClip:s.backgroundClip,
          backgroundSize:s.backgroundSize,backgroundPosition:s.backgroundPosition,font:s.font};
      })}),contentType:"application/json"});
    }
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
      const glyphMinimum=minimum;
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
          throw Error("Missing inside/outside contour witness on one or more sides: "+JSON.stringify({sideCounts,insideMinimum,outsideMinimum,count}));
        minimum=Math.min(minimum,insideMinimum,outsideMinimum);
      }
      let gradientMinimum: number | null = null;
      let gradientPixels=0;
      let gradientWorst: {x:number;y:number;foreground:number[];background:number[]}|null=null;
      if (gradient !== null) {
        const full=await decode(gradient);
        if (full.width!==fg.width||full.height!==fg.height) throw Error("Gradient clip changed during measurement");
        gradientMinimum=Infinity;
        for(let i=0;i<full.pixels.length;i+=4) {
          const a=lum(full.pixels,i), b=lum(bg.pixels,i);
          const ratio=(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
          if(ratio<gradientMinimum){
            gradientMinimum=ratio;
            gradientWorst={x:(i/4)%fg.width,y:Math.floor(i/4/fg.width),foreground:Array.from(full.pixels.slice(i,i+3)),background:Array.from(bg.pixels.slice(i,i+3))};
          }
          gradientPixels++;
        }
        minimum=Math.min(minimum,gradientMinimum);
      }
      return {count, minimum, glyphMinimum, xMin, xMax, width:fg.width, height:fg.height, gradientMinimum, gradientPixels, gradientWorst, insideMinimum, outsideMinimum, sideCounts};
    }, {original, background, black, white, gradient, contour});
    if (measured.count === 0 || !Number.isFinite(measured.minimum)) throw Error("No opaque rendered " + kind + " pixels");
    if (kind === "gradient" && (measured.gradientPixels !== measured.width*measured.height || measured.gradientMinimum === null || !Number.isFinite(measured.gradientMinimum)))
      throw Error("Missing full-length rendered gradient witness");
    if(measured.minimum<required && evidence && subject)
      await saveFailedProbe("ratio "+measured.minimum+" below "+required);
    return {kind, required, devicePixelRatio, ...measured};
  } catch(error) {
    if(evidence && subject) await saveFailedProbe(error instanceof Error?error.message:String(error));
    throw error;
  } finally {
    await element.evaluate((el, {marker, old}) => {
      if (old===null) el.removeAttribute(marker); else el.setAttribute(marker,old);
    }, {marker,old});
  }
}


/**
 * Area fill witness: sample the real left padding, away from borders, text and
 * rounded corners, and the same pixels with only the Area fill removed.
 * The expected foreground and alpha come from the approved palette, not from
 * computed style. This is a compositing witness, not a new tint contrast gate.
 */
export async function renderedAreaTint(page: Page, group: Locator, rgba: readonly [number,number,number,number], evidence: TestInfo) {
  await group.scrollIntoViewIfNeeded();
  await page.evaluate(async()=>{await document.fonts.ready;});
  const marker="data-v2-area-tint-witness";
  const old=await group.getAttribute(marker);
  await group.evaluate((el,key)=>el.setAttribute(key,""),marker);
  try {
    const box=await group.boundingBox();
    const viewport=page.viewportSize();
    if(!box||!viewport)throw Error("Missing Area geometry");
    const x=Math.ceil(box.x)+3;
    const top=Math.max(Math.ceil(box.y)+20,4);
    const bottom=Math.min(Math.floor(box.y+box.height)-20,viewport.height-4);
    const y=Math.floor((top+bottom)/2)-1;
    const clip={x,y,width:2,height:3};
    if(bottom-top<3||x<0||x+2>viewport.width||y<0||y+3>viewport.height)
      throw Error("Area padding not visible for pixel witness");
    const style=await group.evaluate(el=>{
      const s=getComputedStyle(el);
      // The compact rows have no Area padding: the transparent 44px target insets its drawn square instead.
      const square=el.querySelector("li > button.stagingMyPlanComplete");
      const target=square&&getComputedStyle(square),mark=square&&getComputedStyle(square,"::before");
      const inset=square&&target&&mark&&target.backgroundColor==="rgba(0, 0, 0, 0)"&&target.borderLeftWidth==="0px"
        ?square.getBoundingClientRect().left-el.getBoundingClientRect().left+(parseFloat(target.width)-parseFloat(mark.width))/2:0;
      return {image:s.backgroundImage,padding:Math.max(parseFloat(s.paddingLeft),inset),border:parseFloat(s.borderLeftWidth)};
    });
    if(style.image!=="none"||style.padding<6||style.border>2)
      throw Error("Area witness does not have clear padding: "+JSON.stringify(style));
    const original=await page.screenshot({clip,scale:"css",animations:"disabled"});
    const after=await group.boundingBox();
    if(!after||(["x","y","width","height"] as const).some(k=>Math.abs(box[k]-after[k])>0.1))
      throw Error("Area geometry changed");
    const background=await page.screenshot({clip,scale:"css",animations:"disabled",
      style:"["+marker+"]{background-color:transparent!important;}"});
    const result=await page.evaluate(async({original,background,rgba})=>{
      const decode=async(data:string)=>{
        const image=new Image();image.src="data:image/png;base64,"+data;await image.decode();
        const canvas=document.createElement("canvas");canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
        const ctx=canvas.getContext("2d");if(!ctx)throw Error("canvas unavailable");
        ctx.drawImage(image,0,0);return ctx.getImageData(0,0,canvas.width,canvas.height).data;
      };
      const [fg,bg]=await Promise.all([original,background].map(decode));
      if(fg.length!==24||bg.length!==24)throw Error("Area pixel witness clip changed");
      let maxError=0,changedPixels=0;
      const samples:Array<{actual:number[];underlying:number[];expected:number[]}>=[];
      for(let i=0;i<fg.length;i+=4){
        const expected=[0,1,2].map(c=>Math.round(bg[i+c]*(1-rgba[3])+rgba[c]*rgba[3]));
        const actual=Array.from(fg.slice(i,i+3)),underlying=Array.from(bg.slice(i,i+3));
        maxError=Math.max(maxError,...actual.map((v,c)=>Math.abs(v-expected[c])));
        if(actual.some((v,c)=>v!==underlying[c]))changedPixels++;
        samples.push({actual,underlying,expected});
      }
      return {maxError,changedPixels,sampleCount:fg.length/4,samples};
    },{original:original.toString("base64"),background:background.toString("base64"),rgba});
    await persistV2Evidence(evidence,"area-tint-original",{body:original,contentType:"image/png"});
    await persistV2Evidence(evidence,"area-tint-underlying",{body:background,contentType:"image/png"});
    await persistV2Evidence(evidence,"area-tint-measurement",{body:JSON.stringify({clip,rgba,...result},null,2),contentType:"application/json"});
    return result;
  } finally {
    await group.evaluate((el,{marker,old})=>{if(old===null)el.removeAttribute(marker);else el.setAttribute(marker,old);},{marker,old});
  }
}


/** Verify the actual rendered plus, not just its declared SVG path. The
 * centre and four arms must have opaque ink and the four corners must be
 * empty. A missing-glyph square, blank icon, or invisible SVG cannot pass. */
export async function renderedCapturePlus(page: Page, icon: Locator, evidence: TestInfo, name: string) {
  await icon.scrollIntoViewIfNeeded();
  const original=await icon.screenshot({animations:"disabled",scale:"css"});
  const result=await page.evaluate(async({data,ink})=>{
    const img=new Image();img.src="data:image/png;base64,"+data;await img.decode();
    const canvas=document.createElement("canvas");canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
    const ctx=canvas.getContext("2d");if(!ctx)throw Error("canvas unavailable");
    ctx.drawImage(img,0,0);
    const color=(x:number,y:number)=>Array.from(ctx.getImageData(Math.floor(x*canvas.width),Math.floor(y*canvas.height),1,1).data.slice(0,3));
    const matches=(x:number,y:number)=>color(x,y).every((v,c)=>Math.abs(v-ink[c])<=2);
    return {width:canvas.width,height:canvas.height,
      arms:[[.5,.5],[.5,.25],[.5,.75],[.25,.5],[.75,.5]].map(([x,y])=>matches(x,y)),
      emptyCorners:[[.2,.2],[.8,.2],[.2,.8],[.8,.8]].map(([x,y])=>!matches(x,y))};
  },{data:original.toString("base64"),ink:await icon.evaluate(el=>{
    const color=getComputedStyle(el).color.match(/[\d.]+/g);
    if(!color||color.length<3)throw Error("Missing SVG ink");
    return color.slice(0,3).map(Number);
  })});
  await persistV2Evidence(evidence,name+"-image",{body:original,contentType:"image/png"});
  await persistV2Evidence(evidence,name+"-shape",{body:JSON.stringify(result,null,2),contentType:"application/json"});
  if(result.width<16||result.height<16||!result.arms.every(Boolean)||!result.emptyCorners.every(Boolean))
    throw Error("Rendered capture icon is not a plus: "+JSON.stringify(result));
  return renderedContrast(page,icon,3,"text");
}
