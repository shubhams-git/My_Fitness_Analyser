import { geographicRoute,routeFeatures } from './route-geometry.js';
import { activityKind } from './activity-kind.js';

export const REPLAY_VERSION='satellite-replay-v10';
export const REPLAY_SECONDS=22.7;
const descentEnd=3.8, finishHold=1.6;
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
export const angleDelta=(from,to)=>((to-from+540)%360+360)%360-180;
export function bearing(a,b){const rad=Math.PI/180,p=a[1]*rad,q=b[1]*rad,d=(b[0]-a[0])*rad;return Math.atan2(Math.sin(d)*Math.cos(q),Math.cos(p)*Math.sin(q)-Math.sin(p)*Math.cos(q)*Math.cos(d))/rad;}
const mix=(a,b,u)=>a+(b-a)*u;
const mixPoint=(a,b,u)=>[mix(a[0],b[0],u),mix(a[1],b[1],u)];
const smooth=u=>u>.5?1-smooth(1-u):u*u*u*(10+u*(-15+6*u));
export function replayDuration(records){
  const distances=records.map(r=>r.distance).filter(Number.isFinite);
  const km=distances.length>1?Math.max(0,distances.at(-1)-distances[0])/1000:0;
  return Math.round(Math.min(20+1.2*Math.sqrt(km),24.5)*10)/10;
}
export function travelProgress(u){u=clamp(u,0,1);const ramp=.1;if(u<ramp)return u*u/(2*ramp*(1-ramp));if(u>1-ramp)return 1-(1-u)**2/(2*ramp*(1-ramp));return (u-ramp/2)/(1-ramp);}
// Start widening during the last part of traversal, then settle on the whole route.
export function replayPullback(seconds,duration=REPLAY_SECONDS){
 const start=descentEnd+(duration-finishHold-descentEnd)*.84;
 return smooth(clamp((seconds-start)/(duration-.65-start),0,1));
}
export function replayFraming(height,hud,footer){
 const total=hud+footer+32,scale=Math.min(1,Math.max(0,height-80)/Math.max(1,total));
 const top=(hud+16)*scale,bottom=(footer+16)*scale;
 return {fit:{top,bottom,left:24,right:24},chase:{top:Math.max(0,height-top-bottom)*.16,bottom:0,left:0,right:0}};
}
// Find the last sample at or before a time, including duplicate timestamps.
function atOrBefore(rows,time,timeOf){
  let low=0,high=rows.length;
  while(low<high){
    const middle=(low+high)>>1;
    if(timeOf(rows[middle])<=time)low=middle+1;
    else high=middle;
  }
  return low-1;
}
const recordTime=row=>row.t,pointTime=point=>point.row.t;
function interpolatePoint(point,next,time){
  const span=next?.row.t-point.row.t;
  if(!(span>0))return point.coordinate;
  const u=clamp((time-point.row.t)/span,0,1);
  return point.coordinate.map((value,axis)=>mix(value,next.coordinate[axis],u));
}
function positionAt(path,time){
  const index=Math.max(0,atOrBefore(path,time,pointTime));
  return interpolatePoint(path[index],path[index+1],time);
}
const metresBetween=(a,b)=>111195*Math.hypot(
  (b[0]-a[0])*Math.cos((a[1]+b[1])*Math.PI/360),b[1]-a[1]
);
const paceFromSpeed=speed=>Number.isFinite(speed)&&speed>=1000/3600&&speed<=1000/90?1000/speed:null;
const recordedPace=value=>Number.isFinite(value)&&value>=90&&value<=3600?value:null;

// Look back from the recording end for a sustained change from running to
// walking or standing. A later running block rules out an earlier break.
function runFinish(records){
  const end=records.length-1;
  const walkingSpeed=1.75;
  function speedAt(i){
    const row=records[i],previous=records[i-1];
    if(row.speed===0||paceFromSpeed(row.speed)!==null)return row.speed;
    const elapsed=row.t-previous?.t,distance=row.distance-previous?.distance;
    return elapsed>0&&elapsed<=8&&distance>=0&&Number.isFinite(previous?.distance)&&Number.isFinite(row.distance)
      ?distance/elapsed:null;
  }
  let slowTime=0, firstSlow=null;
  for(let i=end;i>0&&records[end].t-records[i].t<=180;i--){
    const speed=speedAt(i),time=records[i].t;
    if(speed!==null&&speed<=walkingSpeed){
      slowTime+=Math.min(5,(records[i+1]?.t??time)-time);
      firstSlow={speed,time};
      continue;
    }
    if(speed===null||paceFromSpeed(speed)===null)continue;
    const recent=[];
    let lastRunningTime=time;
    for(let j=i;j>0&&time-records[j].t<=25;j--){
      if(lastRunningTime-records[j].t>6)break;
      const value=speedAt(j);
      if(value>walkingSpeed&&paceFromSpeed(value)!==null){
        lastRunningTime=records[j].t;
        recent.push({value,time:lastRunningTime});
      }
    }
    if(recent.length<4||time-recent.at(-1).time<8)continue;
    if(!firstSlow)return end;
    const sorted=recent.map(row=>row.value).sort((a,b)=>a-b);
    const baseline=sorted[Math.floor(sorted.length/2)];
    if(firstSlow.speed<=baseline*.62&&(slowTime>=8||firstSlow.time-time>30||firstSlow.speed<=baseline*.4))return i;
    return end;
  }
  return end;
}

// Keep uncertain gaps in the flyover. Only observed movement advances the clock,
// and confirmed stops take no screen time.
function replayTimeline(records,pointAt,activity){
  const spans=[{playback:0,moving:0}], measured=[], derived=[];
  let playback=0,moving=0;
  measured[0]=paceFromSpeed(records[0]?.speed);
  for(let i=1;i<records.length;i++){
    const a=records[i-1],b=records[i],duration=b.t-a.t;
    let distance=null;
    const recordedDistance=Number.isFinite(a.distance)&&Number.isFinite(b.distance)&&b.distance>=a.distance;
    if(recordedDistance){
      distance=b.distance-a.distance;
    }else{
      const start=pointAt.get(i-1),end=pointAt.get(i);
      if(start&&end)distance=metresBetween(start.coordinate,end.coordinate);
    }
    const speed=Math.max(paceFromSpeed(a.speed)===null?0:a.speed,paceFromSpeed(b.speed)===null?0:b.speed);
    const localPace=distance!==null&&duration>0&&duration<=30?paceFromSpeed(distance/duration):null;
    const advances=distance!==null&&distance>=Math.max(.3,duration*(recordedDistance ? .3 : .6));
    const active=duration<=30&&(distance===null?speed>=.6:advances);
    const stopped=!advances&&(distance!==null||Number.isFinite(a.speed)&&Number.isFinite(b.speed))&&speed<.6;
    if(duration>0){
      if(!stopped)playback+=duration;
      if(active)moving+=duration;
    }
    spans.push({playback,moving});
    // A stopped interval cannot replace the last in-motion pace with GPS drift.
    if(i===1&&stopped)measured[0]=null;
    measured[i]=stopped?null:paceFromSpeed(b.speed);
    derived[i]=active?localPace:null;
  }
  const total=Number.isFinite(activity.moving)&&activity.moving>=0?activity.moving:moving;
  const distance=activity.distance??(records.at(-1)?.distance-records[0]?.distance);
  const average=recordedPace(activity.displayedPace)??recordedPace(total/distance*1000);
  const readings=measured.some(value=>value!==null)?measured:average!==null?[]:derived;
  let pace=readings.find(value=>value!=null)??average;
  const paces=records.map((_,i)=>pace=readings[i]??pace);
  const start=records[0]?.t??0,end=records.at(-1)?.t??0;
  function timeAt(progress){
    if(progress<=0)return start;
    if(progress>=1)return end;
    if(!(playback>0))return mix(start,end,progress);
    const target=playback*progress;
    const index=atOrBefore(spans,target,span=>span.playback);
    const a=spans[index],b=spans[index+1];
    if(!b)return end;
    return mix(records[index].t,records[index+1].t,(target-a.playback)/(b.playback-a.playback));
  }
  function movingAt(index,time){
    if(index<0)return 0;
    if(time>=end)return total;
    const a=spans[index],b=spans[index+1];
    const interval=records[index+1]?.t-records[index].t;
    const raw=interval>0?mix(a.moving,b.moving,clamp((time-records[index].t)/interval,0,1)):a.moving;
    return moving>0?raw/moving*total:0;
  }
  return {timeAt,movingAt,paceAt:index=>paces[Math.max(0,index)]??null};
}

export function replayModel(sourceRecords,activity={}){
  const finish=activityKind(activity)==='run'?runFinish(sourceRecords):sourceRecords.length-1;
  const trimmed=finish<sourceRecords.length-1;
  const records=trimmed?sourceRecords.slice(0,finish+1):sourceRecords;
  const route=geographicRoute(records),segmentAt=new Map(),pointAt=new Map(route.points.map(p=>[p.index,p]));
  route.segments.forEach((segment,index)=>segment.forEach(point=>segmentAt.set(point.index,index)));
  const end=records.at(-1)?.t??0;
  const timeline=replayTimeline(records,pointAt,trimmed?{distance:records.at(-1).distance}:activity);
  const completeTrail=routeFeatures(route);
  function sample(time){
    const index=atOrBefore(records,time,recordTime),row=records[index],point=pointAt.get(index),next=pointAt.get(index+1);
    const segment=segmentAt.get(index),path=route.segments[segment];
    const continuous=path&&segmentAt.get(index+1)===segment&&next.row.t>row.t;
    const coordinate=point&&(time===row.t||continuous||index===records.length-1)
      ?interpolatePoint(point,continuous?next:null,time):null;
    return {index,row,coordinate,segment,gap:!coordinate,pace:timeline.paceAt(index),
      moving:timeline.movingAt(index,time)};
  }
  const lastFixAt=time=>route.points[Math.max(0,atOrBefore(route.points,time,pointTime))];
  function coveredTrail(time){
    const covered=[];
    for(const [index,path] of route.segments.entries()){
      if(time<=path[0].row.t)break;
      const coordinates=completeTrail.features[index].geometry.coordinates;
      if(time>=path.at(-1).row.t){
        covered.push(coordinates);
        continue;
      }
      const last=atOrBefore(path,time,pointTime);
      const part=coordinates.slice(0,last+1);
      if(time>path[last].row.t)part.push(interpolatePoint(path[last],path[last+1],time));
      if(part.length>1)covered.push(part);
      break;
    }
    return covered;
  }
  function wake(time,fix,seconds){
    const path=route.segments[fix.segment];
    if(!path||!fix.coordinate)return [];
    const startTime=Math.max(path[0].row.t,time-seconds);
    const first=atOrBefore(path,startTime,pointTime)+1,last=atOrBefore(path,time,pointTime);
    const points=[positionAt(path,startTime)];
    // Retain recorded corners for normal streams; bound projections on dense imports.
    const stride=Math.max(1,Math.ceil((last-first+1)/48));
    for(let index=first;index<=last;index+=stride)points.push(path[index].coordinate);
    points.push(fix.coordinate);
    return points;
  }
  return {route,completeTrail,end,trimmed,duration:replayDuration(records),sample,coveredTrail,wake,lastFixAt,
    timeAt:timeline.timeAt,available:end>0&&route.segments.length>0&&records.every(r=>Number.isFinite(r.t))&&records.every((r,i)=>!i||r.t>=records[i-1].t)};
}
export function replayPhase(seconds,end,duration=REPLAY_SECONDS){
  const t=clamp(seconds,0,duration),finish=duration-finishHold;
  if(t<1.25)return {name:'overview',time:0};
  if(t<descentEnd)return {name:'descent',time:0};
  if(t<finish)return {name:'following',time:travelProgress((t-descentEnd)/(finish-descentEnd))*end,followSeconds:t-descentEnd};
  return {name:'finished',time:end};
}

export function replayShot(model,clock,reduced){
  const phase=reduced?{name:'inspection',time:clock/model.duration*model.end}
    :replayPhase(clock,1,model.duration);
  if(!reduced)phase.time=model.timeAt(phase.time);
  const sample=model.sample(phase.time);
  const following=phase.name==='following';
  const exit=reduced?0:replayPullback(clock,model.duration);
  const coordinate=following||reduced?sample.coordinate
    :phase.name==='finished'?model.lastFixAt(phase.time).coordinate:model.route.points[0].coordinate;
  const energy=following?Math.min(1,phase.followSeconds*2)*(1-exit):0;
  const wake=energy>0?model.wake(phase.time,sample,model.end/model.duration*.75):[];
  const covered=model.coveredTrail(phase.time);
  return {phase,sample,exit,effect:{coordinate,covered,points:wake,seconds:clock,energy,
    overview:following?(1-exit)*Math.min(1,phase.followSeconds):0}};
}

// Sample the camera in playback time so a pause, seek or dropped frame always
// produces the same shot. The runner itself still uses the original GPS fixes.
export function replayFlight(model){
  const fps=24, first=model.route.points[0].coordinate;
  const count=Math.ceil((model.duration-finishHold-descentEnd)*fps);
  const fixes=Array.from({length:count+1},(_,i)=>{
    const time=model.timeAt(replayPhase(descentEnd+i/fps,1,model.duration).time);
    return model.sample(time).coordinate??model.lastFixAt(time).coordinate;
  });
  const fix=i=>fixes[clamp(i,0,count)];
  const initialDirection=fixes.find((point,i)=>i<=2*fps&&metresBetween(first,point)>14);
  const initialBearing=initialDirection?bearing(first,initialDirection):0;
  let heading=initialBearing;
  const frames=fixes.map((_,i)=>{
    const center=[0,0];
    const radius=12;
    for(let offset=-radius;offset<=radius;offset++){
      const target=fix(i-2+offset);
      const weight=(radius+1-Math.abs(offset))/(radius+1)**2;
      center[0]+=target[0]*weight;
      center[1]+=target[1]*weight;
    }
    const behind=fix(i-18),ahead=fix(i+22);
    const delta=metresBetween(behind,ahead)>14?angleDelta(heading,bearing(behind,ahead)):0;
    if(i)heading+=clamp(delta*.055,-25/fps,25/fps);
    return {center:mixPoint(first,center,smooth(clamp(i/14,0,1))),bearing:heading};
  });
  const openingBearing=initialBearing-96,closingBearing=angleDelta(0,heading+22);
  function cameraAt(seconds,framing,{reduced=false,sharpImagery=true}={}){
    const {opening,closing,fit,chase}=framing;
  if(reduced)return {...fit,pitch:0};
    const approach=smooth(clamp((seconds-.58)/(descentEnd-.58),0,1));
    const turn=smooth(clamp(seconds/descentEnd,0,1));
    const index=clamp((seconds-descentEnd)*fps,0,count),start=Math.floor(index),u=index-start;
    const a=frames[start],b=frames[Math.min(count,start+1)],exit=replayPullback(seconds,model.duration);
    const followCenter=mixPoint(a.center,b.center,u);
    const followBearing=mix(a.bearing,b.bearing,u);
    const chaseZoom=Math.min(sharpImagery?(framing.maxChaseZoom??16.6):15.15,
      Math.max(framing.minChaseZoom??0,fit.zoom+(framing.chaseZoomOffset??3.05)));
    return {
      center:mixPoint(mixPoint(opening.center,followCenter,approach),closing.center,exit),
      bearing:mix(openingBearing,followBearing,turn)+angleDelta(followBearing,closingBearing)*exit,
      zoom:mix(mix(opening.zoom-.42,chaseZoom,approach),closing.zoom,exit),
      pitch:mix(56*approach,0,exit),
      padding:{top:chase.top*approach*(1-exit),bottom:0,left:0,right:0}
    };
  }
  return {cameraAt,openingBearing,closingBearing};
}
export function replayMetrics({row,pace,moving}){
  function clock(seconds){
    const rounded=Math.round(seconds),minutes=Math.floor(rounded/60),rest=String(rounded%60).padStart(2,'0');
    return minutes<60?`${minutes}:${rest}`:`${Math.floor(minutes/60)}:${String(minutes%60).padStart(2,'0')}:${rest}`;
  }
  return {pace:pace===null?'N/A':clock(pace),elevation:Number.isFinite(row?.elevation)?String(Math.round(row.elevation)):'—',
    distance:Number.isFinite(row?.distance)?(row.distance/1000).toFixed(2):'—',moving:clock(moving)};
}
