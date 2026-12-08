import { replayMetrics,replayShot } from './replay-model.js';
import { replayEffects,tracePath } from './replay-lightning.js';
import { routeMarkers } from './route-geometry.js';

const width=540,height=960,scale=2,fps=30,bitrate=9_000_000;
const frame={x:270,y:443,halfWidth:216,halfHeight:203};
const display='"Barlow Condensed", system-ui, sans-serif';
const body='Manrope, sans-serif';
const ink='#f2f7fc', muted='#b8c2ce', accent='#ffae89';
const radians=Math.PI/180;
const zoomScale=zoom=>512*2**zoom/360;

function storyProjection(route,flight){
  const [[west,south],[east,north]]=route.bounds;
  const center=[(west+east)/2,(south+north)/2],aspect=Math.cos(center[1]*radians);
  const rotated=(coordinate,origin,cos,sin)=>{
    const x=(coordinate[0]-origin[0])*aspect,y=origin[1]-coordinate[1];
    return [x*cos+y*sin,y*cos-x*sin];
  };
  const fit=bearing=>{
    const cos=Math.cos(bearing*radians),sin=Math.sin(bearing*radians);
    let extentX=0,extentY=0;
    for(const {coordinate}of route.points){
      const [x,y]=rotated(coordinate,center,cos,sin);
      extentX=Math.max(extentX,Math.abs(x));
      extentY=Math.max(extentY,Math.abs(y));
    }
    const pixelsPerDegree=Math.min(frame.halfWidth/extentX,frame.halfHeight/extentY);
    return {center,bearing,zoom:Math.min(15,Math.log2(pixelsPerDegree*360/512))};
  };
  const framing={fit:fit(0),opening:fit(flight.openingBearing),closing:fit(flight.closingBearing),
    chase:{top:0},chaseZoomOffset:2.8};
  return {framing,project(camera){
    const cos=Math.cos(camera.bearing*radians),sin=Math.sin(camera.bearing*radians);
    const pitch=camera.pitch*radians,pixels=zoomScale(camera.zoom);
    const tilt=Math.sin(pitch)/640,vertical=Math.cos(pitch);
    return coordinate=>{
      const [x,y]=rotated(coordinate,camera.center,cos,sin);
      const depth=1-y*pixels*tilt;
      if(depth<.14)return [NaN,NaN];
      return [frame.x+x*pixels/depth,frame.y+y*pixels*vertical/depth];
    };
  },aspect,center};
}

function drawGrid(ctx,view,camera,project){
  const {aspect,center,framing}=view;
  const base=10**Math.round(Math.log10(68/zoomScale(framing.fit.zoom)));
  const reach=1400/zoomScale(camera.zoom);
  for(const [step,opacity] of [[base,.14],[base/5,.08*Math.min(1,camera.pitch/38)]]){
    if(opacity<=0)continue;
    const [cx,cy]=camera.center;
    const dx=step/aspect,rx=reach/aspect;
    const firstX=Math.ceil((cx-rx-center[0])/dx),lastX=Math.floor((cx+rx-center[0])/dx);
    const firstY=Math.ceil((cy-reach-center[1])/step),lastY=Math.floor((cy+reach-center[1])/step);
    // Stop the grid at the near plane so none of its lines flip over the camera.
    function line(a,b){
      let previous=false;
      for(let i=0;i<=8;i++){
        const [x,y]=project([a[0]+(b[0]-a[0])*i/8,a[1]+(b[1]-a[1])*i/8]);
        if(!Number.isFinite(x)){previous=false;continue;}
        if(previous)ctx.lineTo(x,y);
        else ctx.moveTo(x,y);
        previous=true;
      }
    }
    ctx.beginPath();
    for(let i=firstX;i<=lastX;i++){
      const x=center[0]+i*dx;
      line([x,cy-reach],[x,cy+reach]);
    }
    for(let i=firstY;i<=lastY;i++){
      const y=center[1]+i*step;
      line([cx-rx,y],[cx+rx,y]);
    }
    ctx.strokeStyle=`rgb(142 176 206 / ${opacity})`;
    ctx.lineWidth=.7;
    ctx.stroke();
  }
}

function titleLines(ctx,title,maxWidth){
  const lines=[''];
  for(const word of title.trim().split(/\s+/)){
    const last=lines.length-1,candidate=lines[last]?`${lines[last]} ${word}`:word;
    if(!lines[last]||ctx.measureText(candidate).width<=maxWidth){
      lines[last]=candidate;
    }else if(last===0){
      lines.push(word);
    }else{
      let short=lines[last];
      while(short&&ctx.measureText(`${short}…`).width>maxWidth)short=short.slice(0,-1);
      lines[last]=`${short.trimEnd()}…`;
      break;
    }
  }
  return lines;
}

function storyPainter(canvas,activity,model,flight){
  const ctx=canvas.getContext('2d',{alpha:false});
  if(!ctx)throw new Error('This browser could not prepare the Story canvas.');
  ctx.scale(scale,scale);
  const paintEffects=replayEffects(model.route);
  const view=storyProjection(model.route,flight);
  const route=model.completeTrail.features.map(feature=>feature.geometry.coordinates);
  const markers=routeMarkers(model.route).slice(0,2);
  const atmosphere=ctx.createRadialGradient(309,447,20,286,468,520);
  atmosphere.addColorStop(0,'#20394c');
  atmosphere.addColorStop(.49,'#10202e');
  atmosphere.addColorStop(1,'#080e16');
  const shade=ctx.createLinearGradient(0,0,0,height);
  for(const [at,color] of [[0,'#080e16'],[.21,'#080e16fa'],[.32,'#080e1600'],
    [.60,'#080e1600'],[.73,'#080e16fa'],[1,'#080e16']])shade.addColorStop(at,color);
  const margin=42,maxWidth=width-margin*2;
  const titleFont=`italic 700 58px ${display}`;
  ctx.font=titleFont;
  const lines=titleLines(ctx,activity.title,maxWidth);
  const date=new Date(`${activity.date}T00:00:00Z`);
  const dateLabel=Number.isFinite(date.getTime())?new Intl.DateTimeFormat('en-AU',{
    day:'numeric',month:'short',year:'numeric',timeZone:'UTC'
  }).format(date):'';

  function text(value,x,y,font,color,limit=maxWidth){
    ctx.fillStyle=color;
    ctx.font=font;
    ctx.fillText(value,x,y,limit);
  }

  return (seconds,shot)=>{
    const camera=flight.cameraAt(seconds,view.framing);
    const project=view.project(camera);
    ctx.fillStyle=atmosphere;
    ctx.fillRect(0,0,width,height);
    drawGrid(ctx,view,camera,project);

    ctx.lineJoin='round';
    ctx.lineCap='round';
    ctx.beginPath();
    tracePath(ctx,route,coordinate=>{
      const [x,y]=project(coordinate);
      return Math.abs(x-frame.x)<width*1.49&&Math.abs(y-frame.y)<height*1.49?[x,y]:[NaN,NaN];
    });
    for(const [lineWidth,color] of [[10,'#090e17b5'],[3,'#91aabb']]){
      ctx.lineWidth=lineWidth;
      ctx.strokeStyle=color;
      ctx.stroke();
    }
    paintEffects(ctx,coordinate=>{
      const [x,y]=project(coordinate);
      return {x,y};
    },width,height,shot.effect,288);

    ctx.save();
    for(const [i,marker] of markers.entries()){
      const opacity=i===0?1-Math.min(1,seconds/1.5):shot.exit;
      if(opacity<=0)continue;
      const [x,y]=project(marker.coordinate);
      if(!Number.isFinite(x))continue;
      ctx.globalAlpha=opacity;
      ctx.fillStyle='#101b27';
      ctx.strokeStyle=i===0?ink:accent;
      ctx.lineWidth=1.5;
      ctx.beginPath();
      ctx.arc(x,y,6,0,2*Math.PI);
      ctx.fill();
      ctx.stroke();
      text(i===0?'Start':'Finish',x+12,y+5,`700 13px ${body}`,ink,44);
    }
    ctx.restore();

    ctx.fillStyle=shade;
    ctx.fillRect(0,0,width,height);
    for(const [i,line] of lines.entries())text(line,margin,168+i*51,titleFont,ink);
    if(dateLabel)text(dateLabel,margin,199+(lines.length-1)*51,`600 15px ${body}`,muted);

    const metrics=replayMetrics(shot.sample);
    const finished=shot.phase.name==='finished';
    const totalDistance=Number.isFinite(activity.distance)&&activity.distance>0?activity.distance:null;
    const distance=finished&&totalDistance!==null?(totalDistance/1000).toFixed(2):metrics.distance;
    const progress=finished?1:totalDistance===null?0:Math.min(1,Math.max(0,(shot.sample.row?.distance??0)/totalDistance));
    ctx.fillStyle='#526675';
    ctx.fillRect(margin,688,maxWidth,1);
    if(progress>0){
      ctx.fillStyle=accent;
      ctx.fillRect(margin,687,maxWidth*progress,2);
    }
    const columns=[['DISTANCE · KM',distance,ink],['PACE · /KM',metrics.pace,accent],['MOVING TIME',metrics.moving,ink]];
    for(const [index,[label,value,color]] of columns.entries()){
      const x=margin+index*156;
      ctx.letterSpacing='1px';
      text(label,x,718,`800 12px ${body}`,muted,140);
      ctx.letterSpacing='0px';
      text(value,x,775,`700 54px ${display}`,color,140);
    }
  };
}

export async function recordReplayStory({activity,model,flight,speed=1,signal,onProgress}){
  const canvas=document.createElement('canvas');
  canvas.width=width*scale;
  canvas.height=height*scale;
  const [{Output,Mp4OutputFormat,BufferTarget,CanvasSource,canEncodeVideo}]=await Promise.all([
    import('/assets/vendor/mediabunny.min.mjs'),
    document.fonts.load(`italic 700 58px ${display}`),
    document.fonts.load(`700 54px ${display}`),
    document.fonts.load(`800 12px ${body}`)
  ]);
  if(!await canEncodeVideo('avc',{width:canvas.width,height:canvas.height,bitrate})){
    throw new Error('MP4 export needs H.264 encoding support. Try this in current Safari or Chrome.');
  }
  signal.throwIfAborted();
  const paint=storyPainter(canvas,activity,model,flight);
  const target=new BufferTarget(),source=new CanvasSource(canvas,{codec:'avc',bitrate});
  const output=new Output({format:new Mp4OutputFormat(),target});
  output.addVideoTrack(source,{frameRate:fps});
  try{
    await output.start();
    // Keep the settled route and its final stats readable at every speed.
    const frames=Math.ceil(((model.duration-.65)/speed+1.05)*fps);
    let percent=-1;
    for(let index=0;index<frames;index++){
      signal.throwIfAborted();
      const timestamp=index/fps,seconds=Math.min(timestamp*speed,model.duration);
      const next=Math.floor(index/frames*20)*5;
      if(next!==percent){percent=next;onProgress(percent);}
      paint(seconds,replayShot(model,seconds,false));
      await source.add(timestamp,1/fps);
      if(index%4===0)await new Promise(resolve=>setTimeout(resolve,0));
    }
    onProgress(100);
    source.close();
    await output.finalize();
    signal.throwIfAborted();
    return new Blob([target.buffer],{type:'video/mp4'});
  }finally{
    if(output.state==='started')await output.cancel();
  }
}
