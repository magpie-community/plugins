import { expect,test } from 'bun:test';
import { makeRenderer } from '../src/render/capture.mjs';

test('本机 Chromium 在独立进程渲染 WebP，外部图片没有网络请求',async()=>{
  let hits=0;
  const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(){hits++;return new Response('blocked');}});
  try {
    const capture=makeRenderer(); expect(typeof capture).toBe('function');
    const image=await capture(`<html><style>body{background:#25af51}</style><img src="http://127.0.0.1:${server.port}/external"><svg width="90" height="90"><circle r="30" cx="42" cy="42" fill="red"/></svg></html>`);
    expect([image.width,image.height]).toEqual([960,600]);
    expect(Buffer.from(image.bytes.subarray(8,12)).toString()).toBe('WEBP');
    expect(image.bytes.length).toBeGreaterThan(100);
    expect(image.animation).toBeNull();
    const moving=await capture(`<style>body{background:red}</style><script>setInterval(()=>document.body.style.background=document.body.style.background==='blue'?'red':'blue',200)</script><img src="http://127.0.0.1:${server.port}/external">`);
    expect(Buffer.from(moving.animation).subarray(8,16).toString()).toBe('WEBPVP8X');
    expect(Buffer.from(moving.animation).includes('ANIM')).toBe(true);
    expect(Buffer.from(moving.animation).includes('ANMF')).toBe(true);
    expect(hits).toBe(0);
  } finally {await server.stop(true);}
},30000);
