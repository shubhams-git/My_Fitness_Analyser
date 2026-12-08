import { replayMetrics,replayShot } from './replay-model.js';
import { replayEffects } from './replay-lightning.js';
import { loadMapLibrary } from './route-maps.js';
import { addReplayRoute,createReplayMap,frameReplayMap,MAPTILER_LOGO } from './satellite-replay.js';

const width=540,height=960,scale=2,fps=30,bitrate=14_000_000;
const display='"Barlow Condensed", system-ui, sans-serif';
const body='Manrope, sans-serif';
const ink='#f2f7fc', muted='#b8c2ce', accent='#ffae89';
async function loadStoryLogo(signal){
  const response=await fetch(MAPTILER_LOGO,{credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
  if(!response.ok)throw new Error('Map credits could not load. Try downloading again.');
  const url=URL.createObjectURL(await response.blob());
  try{
    const logo=new Image();
    logo.src=url;
    await logo.decode();
    return logo;
  }finally{
    URL.revokeObjectURL(url);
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

function storyPainter(canvas,activity,model,logo){
  const ctx=canvas.getContext('2d',{alpha:false});
  if(!ctx)throw new Error('This browser could not prepare the Story canvas.');
  ctx.scale(scale,scale);
  const paintEffects=replayEffects(model.route);
  const shade=ctx.createLinearGradient(0,0,0,height);
  for(const [at,color] of [[0,'#080e16'],[.19,'#080e16ba'],[.31,'#080e1600'],
    [.61,'#080e1600'],[.75,'#080e16f5'],[1,'#080e16']])shade.addColorStop(at,color);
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

  return (map,shot)=>{
    ctx.drawImage(map.getCanvas(),0,0,width,height);
    paintEffects(ctx,coordinate=>map.project(coordinate),width,height,shot.effect,288);

    ctx.fillStyle=shade;
    ctx.fillRect(0,0,width,height);
    for(const [i,line] of lines.entries())text(line,margin,168+i*51,titleFont,ink);
    if(dateLabel)text(dateLabel,margin,199+(lines.length-1)*51,`600 15px ${body}`,muted);

    const metrics=replayMetrics(shot.sample);
    const finished=shot.phase.name==='finished';
    const totalDistance=Number.isFinite(activity.distance)&&activity.distance>0&&!model.trimmed?activity.distance:null;
    const distance=finished&&totalDistance!==null?(totalDistance/1000).toFixed(2):metrics.distance;
    const routeDistance=totalDistance??model.sample(model.end).row?.distance;
    const progress=finished?1:routeDistance>0?Math.min(1,Math.max(0,(shot.sample.row?.distance??0)/routeDistance)):0;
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
    ctx.fillStyle='#f2f7fc';
    ctx.fillRect(margin,796,62,19);
    ctx.drawImage(logo,margin+3,798,56,15);
    text('© MapTiler · © OpenStreetMap contributors',margin+72,810,`650 11px ${body}`,muted,365);

  };
}

function waitForMap(map,model,signal){
  return new Promise((resolve,reject)=>{
    let loaded=false,imagery=false;
    const timeout=setTimeout(()=>finish(new Error('Story imagery took too long to load. Try downloading again.')),45000);
    const abort=()=>finish(signal.reason);
    function finish(error){
      clearTimeout(timeout);
      signal.removeEventListener('abort',abort);
      map.off('load',load);
      map.off('sourcedata',sourceData);
      map.off('idle',idle);
      if(error)reject(error);
      else resolve();
    }
    function load(){
      addReplayRoute(map,model);
      map.setPaintProperty('earth','raster-fade-duration',0);
      loaded=true;
    }
    function sourceData(event){
      if(event.sourceId==='satellite'&&event.tile?.state==='loaded')imagery=true;
    }
    function idle(){
      if(loaded&&imagery&&map.areTilesLoaded())finish();
    }
    signal.addEventListener('abort',abort,{once:true});
    map.on('load',load);
    map.on('sourcedata',sourceData);
    map.on('idle',idle);
  });
}

function waitForTiles(map,signal){
  if(map.areTilesLoaded())return;
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>finish(new Error('Full-detail map tiles took too long to load. Try downloading again.')),30000);
    const abort=()=>finish(signal.reason);
    const idle=()=>finish();
    function finish(error){
      clearTimeout(timeout);
      signal.removeEventListener('abort',abort);
      map.off('idle',idle);
      if(error)reject(error);
      else resolve();
    }
    signal.addEventListener('abort',abort,{once:true});
    map.on('idle',idle);
  });
}

export async function recordReplayStory({activity,model,flight,speed=1,mapTilerBrowserKey,container,signal:parentSignal,onProgress}){
  if(!mapTilerBrowserKey)throw new Error('High-detail satellite imagery is unavailable for this session.');
  const graphics=new AbortController();
  const signal=AbortSignal.any([parentSignal,graphics.signal]);
  const canvas=document.createElement('canvas');
  canvas.width=width*scale;
  canvas.height=height*scale;
  const [{Map},logo,{Output,Mp4OutputFormat,BufferTarget,CanvasSource,canEncodeVideo}]=await Promise.all([
    loadMapLibrary(),loadStoryLogo(signal),import('/assets/vendor/mediabunny.min.mjs'),
    document.fonts.load(`italic 700 58px ${display}`),
    document.fonts.load(`700 54px ${display}`),
    document.fonts.load(`800 12px ${body}`)
  ]);
  if(!await canEncodeVideo('avc',{width:canvas.width,height:canvas.height,bitrate})){
    throw new Error('MP4 export needs H.264 encoding support. Try this in current Safari or Chrome.');
  }
  signal.throwIfAborted();
  const paint=storyPainter(canvas,activity,model,logo);
  const stage=document.createElement('div'),host=document.createElement('div');
  stage.className='satellite-export-stage';
  stage.setAttribute('aria-hidden','true');
  host.className='satellite-canvas';
  stage.append(host);
  container.append(stage);
  const target=new BufferTarget(),source=new CanvasSource(canvas,{codec:'avc',bitrate});
  const output=new Output({format:new Mp4OutputFormat(),target});
  output.addVideoTrack(source,{frameRate:fps});
  let map;
  try{
    map=createReplayMap(Map,host,model,mapTilerBrowserKey,{
      pixelRatio:scale,canvasContextAttributes:{preserveDrawingBuffer:true}
    });
    map.on('webglcontextlost',()=>graphics.abort(new Error('The map lost its graphics connection. Try downloading again.')));
    map.on('error',event=>{
      if(event.sourceId==='satellite')graphics.abort(new Error('A satellite tile could not load. Try downloading again.'));
    });
    const framing={...frameReplayMap(map,model,flight,280,210),minChaseZoom:17.3,maxChaseZoom:17.8,chaseZoomOffset:4.3};
    map.jumpTo(flight.cameraAt(0,framing));
    await waitForMap(map,model,signal);
    signal.throwIfAborted();
    await output.start();
    // Keep the settled route and its final stats readable at every speed.
    const frames=Math.ceil(((model.duration-.65)/speed+1.05)*fps);
    let percent=-1;
    for(let index=0;index<frames;index++){
      signal.throwIfAborted();
      const timestamp=index/fps,seconds=Math.min(timestamp*speed,model.duration);
      const next=Math.floor(index/frames*20)*5;
      if(next!==percent){percent=next;onProgress(percent);}
      map.jumpTo(flight.cameraAt(seconds,framing));
      map.redraw();
      signal.throwIfAborted();
      await waitForTiles(map,signal);
      signal.throwIfAborted();
      paint(map,replayShot(model,seconds,false));
      await source.add(timestamp,1/fps);
      if(index%4===0)await new Promise(resolve=>setTimeout(resolve,0));
    }
    onProgress(100);
    source.close();
    await output.finalize();
    signal.throwIfAborted();
    return new Blob([target.buffer],{type:'video/mp4'});
  }finally{
    map?.remove();
    stage.remove();
    if(output.state==='started')await output.cancel();
  }
}
