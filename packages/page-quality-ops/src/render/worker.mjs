import { chromium } from 'playwright-core';
import { animatedWebp } from './animated-webp.mjs';

const source=(await Bun.stdin.text()).trim().replace(/^```(?:html)?\s*\n?([\s\S]+?)\n?```$/i,'$1');
if(!source || Buffer.byteLength(source)>524288) throw Error('invalid_html');
let browser;
const timeout=setTimeout(()=>{void browser?.close();},15000);
try {
  browser=await chromium.launch({executablePath:process.argv[2],headless:true,chromiumSandbox:true,timeout:6000,
    args:['--disable-background-networking','--disable-extensions','--disable-sync','--disable-breakpad','--disable-crash-reporter','--no-pings','--disable-quic','--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disk-cache-size=1','--media-cache-size=1']});
  const context=await browser.newContext({viewport:{width:960,height:600},deviceScaleFactor:1,offline:true,acceptDownloads:false,serviceWorkers:'block',permissions:[]});
  await context.route('**/*',route=>route.abort());
  await context.routeWebSocket('**/*',socket=>socket.close());
  const page=await context.newPage();
  const frameHost='https://quality-render.invalid/';
  await page.route(frameHost,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><body style="margin:0"><iframe title="检测内容" sandbox="allow-scripts" style="display:block;border:0;width:960px;height:600px"></iframe></body></html>'}),{times:1});
  await page.goto(frameHost,{waitUntil:'domcontentloaded'});
  const policy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";
  await page.locator('iframe').evaluate((frame,{source,policy})=>{frame.srcdoc=`<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">${source}`;},{source,policy});
  await page.waitForTimeout(800);
  const pixels=await page.screenshot({type:'png',timeout:3000});
  const interval=150, start=performance.now();
  const frames=[pixels];
  let size=pixels.length;
  for(let index=1;index<20;index++){
    try {
      const wait=start+index*interval-performance.now();
      if(wait>0)await Bun.sleep(wait);
      const next=await page.screenshot({type:'png',timeout:600});
      size+=next.length;
      if(size>16*1024*1024)break;
      frames.push(next);
    } catch {break;}
  }
  await context.close();
  const trusted=await browser.newContext({offline:true,serviceWorkers:'block'});
  const encoder=await trusted.newPage();
  const encode=async (images,width,height,qualities)=>{
    const encoded=await encoder.evaluate(async ({images,width,height,qualities})=>{
      const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
      const context=canvas.getContext('2d',{alpha:false});
      const results=[];
      for(const source of images){
        const image=new Image();image.src=`data:image/png;base64,${source}`;await image.decode();
        context.drawImage(image,0,0,width,height);
        for(const quality of qualities){
          const data=canvas.toDataURL('image/webp',quality);
          if(data.startsWith('data:image/webp;base64,') && data.length<1398128){results.push(data.split(',')[1]);break;}
        }
      }
      return results;
    },{images:images.map(image=>image.toString('base64')),width,height,qualities});
    return encoded.map(image=>Buffer.from(image,'base64'));
  };
  const [thumbnail]=await encode([pixels],960,600,[.76,.60]);
  if(!thumbnail)throw Error('image_too_large');
  let animation=Buffer.alloc(0);
  if(frames.length>1 && frames.some(frame=>!frame.equals(pixels))){
    try {
      const encoded=await encode(frames,640,400,[.68]);
      if(encoded.length===frames.length){
        const candidate=animatedWebp(encoded,640,400,interval);
        if(candidate.length<=3*1024*1024)animation=candidate;
      }
    } catch {}
  }
  const sizeHeader=Buffer.alloc(4);
  sizeHeader.writeUInt32LE(thumbnail.length);
  await Bun.write(Bun.stdout,Buffer.concat([sizeHeader,thumbnail,animation]));
} finally {clearTimeout(timeout);await browser?.close();}
