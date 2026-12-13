// A 200-column pixel skyline. Each tier changes the height and footprint of the HQ.
(() => {
  function paint(ctx,y,tier,style) {
    const night=style==='shell',print=style==='paper',mono=style==='minimal'
    const ink=night?'#0f1028':print?'#252726':mono?'#0a423a':'#18224c'
    const snow=night?'#c0d5ff':print?'#fcf2d9':'#fffdf2'
    const sky=night?'#242451':print?'#efe3ca':mono?'#dcf4eb':'#85d5ff'
    const mist=night?'#68519d':print?'#e2d4b7':mono?'#cae6dd':'#b4ecff'
    const far=night?'#523878':print?'#c5bba3':mono?'#a0cec2':'#75bedc'
    const mid=night?'#31285c':print?'#918977':mono?'#72b5aa':'#4a91bc'
    const bright=night?'#ff79ad':print?'#cb452a':mono?'#008674':'#f85e3b'
    const gold=night?'#ffed97':print?'#edb553':mono?'#ffc852':'#ffcf3c'
    const trim=night?'#8b76f1':print?'#88816e':mono?'#429887':'#577cff'
    const glass=night?'#47418e':print?'#6b7976':mono?'#39867d':'#2563a6'
    const shine=night?'#70eff2':print?'#c0d1c1':mono?'#8bd5bd':'#72ebed'
    const grass=night?'#296380':print?'#848c55':mono?'#368d69':'#3bae76'
    const leaf=night?'#6cbdae':print?'#c9cb82':mono?'#abdb83':'#b2ed60'
    ctx.save();ctx.translate(0,y);ctx.scale(4,4)
    ctx.beginPath();ctx.rect(0,0,200,101);ctx.clip()
    const box=(x,y,w,h,c)=>{ctx.fillStyle=c;ctx.fillRect(x,y,w,h)}
    const frame=(x,y,w,h,c)=>{box(x,y,w,h,ink);box(x+1,y+1,w-2,h-2,c)}
    const disc=(x,y,r,c)=>{
      for(let i=-r;i<=r;i++) {
        const l=Math.round(Math.sqrt(r*r-i*i))
        box(x-l,y+i,l*2+1,1,c)
      }
    }
    function sparkle(x,y,c) {
      box(x,y-3,1,7,c);box(x-3,y,7,1,c);box(x-1,y-1,3,3,c);box(x,y,1,1,snow)
    }
    function cloud(x,y,w) {
      const c=night?'#8063ab':snow
      box(x,y,w,3,c);box(x+4,y-3,w-10,4,c);box(x+9,y-6,w-20,3,c)
      box(x+6,y+3,w-5,1,night?far:mist)
    }
    box(0,0,200,101,sky)
    for(let i=0;i<5;i++) box(0,32+i*4,200,1+i, mist)
    box(0,52,200,48,mist)
    disc(158,25,14,night?snow:gold)
    if(night) disc(153,21,12,sky)
    cloud(-3,19,40);cloud(33,35,29);cloud(129,36,25);cloud(166,24,37)
    if(night) for(let i=0;i<55;i++) box(i*53%200,i*23%45,1,1,snow)
    for(const [x,h] of [[2,46],[13,37],[24,52],[32,44],[41,60],[50,50],[144,41],[160,53],[171,39],[184,50],[194,39]]) {
      box(x,h,10,89-h,far);box(x+2,h-2,6,3,far)
      for(let r=h+3;r<80;r+=5) for(let j=0;j<3;j++) box(x+2+j*3,r,1,2,mist)
    }
    for(let j=0;j<17;j++) {
      const h=55+j*13%17,x=j*13-3
      box(x,h,12,35,mid);box(x+1,h-2,6,2,mid)
      for(let k=0;k<6;k++) box(x+2,h+2+k*4,7,1,far)
    }
    box(0,84,200,17,ink);box(0,85,200,6,grass);box(0,91,200,9,night?mid:glass)
    box(0,92,200,1,snow);for(let x=0;x<200;x+=15) box(x,97,8,1,gold)
    function tree(x,y,r) {
      box(x-1,y-9,3,10,ink)
      disc(x,y-r-4,r+1,ink);disc(x,y-r-4,r,grass);disc(x-1,y-r-6,r-2,leaf)
      box(x-2,y-r-7,3,1,snow);box(x,y-r-1,1,r+1,ink);box(x-2,y-r,2,1,ink)
    }
    for(const x of [3,14,29,39,159,169,182,196]) tree(x,88,x%3+5)
    function tower(x,top,w,base,primary) {
      const shade=night?'#6357b5':print?'#bd9d70':mono?'#6dafa0':'#eb9e52'
      frame(x+6,top,w,base-top,trim)
      frame(x,top,w,base-top,primary?snow:shade)
      for(let z=top+5;z<base-9;z+=10){
        box(x+1,z-1,w-2,8,ink)
        for(let i=x+3;i<x+w-4;i+=6) {
          const warm=(i*7+z+3)%5===1
          box(i,z,5,5,warm?gold:glass)
          box(i,z,5,1,warm?snow:shine)
          box(i,z+1,1,2,warm?snow:shine)
          if((i+z)%4===1) {
            box(i+2,z+2,2,2,ink);box(i+1,z+4,4,1,ink)
          }
        }
        box(x+w,z,5,5,ink);box(x+w+2,z+1,1,3,shine)
        box(x+1,z+7,w-2,1,shade)
      }
      frame(x-2,top-2,w+10,5,ink);box(x-1,top-1,w+8,1,snow);box(x-1,top,w+2,2,primary?gold:trim)
      if(!primary) {
        frame(x+4,top-7,9,5,trim);box(x+6,top-5,5,1,ink)
        box(x+w-6,top-10,1,8,ink);box(x+w-7,top-10,3,2,bright)
      }
    }
    const top=82-Math.max(tier,1)*9
    if(tier>=3) {
      tower(49,Math.max(43,top+19),30,88,false)
      tower(120,Math.max(51,top+27),28,88,false)
    }
    if(tier>=5) {
      frame(47,77,36,11,snow);frame(120,77,37,11,snow)
      for(let i=0;i<2;i++) for(let col=0;col<6;col++){
        const u=49+73*i+col*5
        box(u,79,4,7,glass);box(u,79,4,2,shine);box(u,83,4,1,trim)
      }
    }
    tower(75,top,44,89,true)
    frame(74,76,47,13,snow);frame(88,77,17,12,ink)
    box(90,79,5,9,shine);box(97,79,6,9,glass);box(99,79,4,2,shine)
    for(let j=0;j<9;j++){box(75+5*j,75,5,4,j%2?bright:gold);box(75+5*j,79,5,1,ink)}
    frame(89,top-12,17,12,ink)
    box(90,top-11,15,10,bright)
    const logo=['011100111','100100010','111100010','100100010','100100111']
    logo.forEach((row,j)=>[...row].forEach((ch,k)=>{if(ch==='1')box(93+k,top-9+j,1,1,snow)}))
    box(82,top-16,1,14,ink);box(83,top-16,9,5,bright);box(92,top-15,2,3,bright);box(82,top-17,2,1,gold)
    if(tier>=4){box(113,top-11,1,10,ink);box(112,top-12,3,3,bright);box(113,top-12,1,1,snow)}
    tree(49,89,6);tree(148,89,5);tree(25,90,4);tree(179,89,4)
    function employee(x,z,c) {
      box(x-2,z-6,5,6,ink);box(x-1,z-7,3,1,ink);box(x-1,z-5,3,2,gold)
      box(x-2,z-2,5,2,c);box(x-2,z,2,1,ink);box(x+1,z,2,1,ink);box(x+1,z-5,1,1,ink)
    }
    const xs=[92,108,64,136,55,116,82,32,172,101,73]
    xs.slice(0,tier?Math.min(xs.length,tier*2-1):0).forEach((x,i)=>employee(x,89+i%3,[bright,shine,gold][i%3]))
    frame(151,89,17,7,gold);frame(154,86,11,5,gold);box(155,87,4,3,glass);box(160,87,4,3,glass)
    for(const u of [154,164]) {disc(u,96,2,ink);box(u,96,1,1,snow)}
    // Airship, with a striped envelope and a suspended cabin.
    frame(18,31,23,8,ink);frame(21,29,17,12,ink);box(20,32,20,6,snow);box(22,30,15,10,snow)
    box(21,35,19,3,bright);box(23,38,13,2,bright);box(27,30,4,9,gold)
    frame(15,32,5,6,bright);frame(26,41,7,3,ink);box(28,42,3,1,shine)
    for(const [x,z] of [[44,14],[13,49],[131,18],[61,27],[182,35]]) sparkle(x,z,night?gold:snow)
    for(const [x,z] of [[46,29],[58,12],[137,28],[174,47]]) {
      disc(x,z,4,ink);disc(x,z,3,gold);box(x-1,z-2,1,4,snow);box(x+1,z-1,1,3,bright)
    }
    ctx.restore()
  }
  globalThis.drawCity=paint
})()
