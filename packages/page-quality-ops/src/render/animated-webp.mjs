function chunk(type, data) {
  const header=Buffer.alloc(8);
  header.write(type);
  header.writeUInt32LE(data.length,4);
  return Buffer.concat(data.length%2 ? [header,data,Buffer.alloc(1)] : [header,data]);
}

function frameData(image) {
  const parts=[];
  for(let offset=12;offset+8<=image.length;){
    const type=image.toString('ascii',offset,offset+4);
    const length=image.readUInt32LE(offset+4);
    const end=offset+8+length+(length%2);
    if(end>image.length)throw Error('invalid_frame');
    if(['VP8 ','VP8L','ALPH'].includes(type))parts.push(image.subarray(offset,end));
    offset=end;
  }
  if(!parts.length)throw Error('invalid_frame');
  return Buffer.concat(parts);
}

export function animatedWebp(images,width,height,interval) {
  const canvas=Buffer.alloc(10);
  canvas[0]=2;
  canvas.writeUIntLE(width-1,4,3);
  canvas.writeUIntLE(height-1,7,3);
  const frame=Buffer.alloc(16);
  frame.writeUIntLE(width-1,6,3);
  frame.writeUIntLE(height-1,9,3);
  frame.writeUIntLE(interval,12,3);
  frame[15]=2;
  const payload=Buffer.concat([Buffer.from('WEBP'),chunk('VP8X',canvas),chunk('ANIM',Buffer.alloc(6)),
    ...images.map(image=>chunk('ANMF',Buffer.concat([frame,frameData(image)])))]);
  return chunk('RIFF',payload);
}
