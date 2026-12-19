const POINTS = 48;
const SIZE = 100;
const ANGLE_RANGE = Math.PI / 4;
const ANGLE_PRECISION = Math.PI / 90;

const templates = [
  {name:'circle', spell:'fireball', rune:'○', points:circle()},
  {name:'line', spell:'heal', rune:'↑', points:[[0,0],[0,100]]},
  {name:'cross', spell:'heal', rune:'✚', points:[[0,35],[100,35],[50,35],[50,100],[50,0]]},
  {name:'arc', spell:'shield', rune:'⌒', points:[[0,100],[4,60],[18,28],[50,10],[82,28],[96,60],[100,100]]},
  {name:'triangle', spell:'icewall', rune:'△', points:[[50,0],[100,100],[0,100],[50,0]]},
  {name:'zigzag', spell:'lightning', rune:'ϟ', points:[[10,5],[70,5],[25,48],[80,48],[15,100]]},
  {name:'spiral', spell:'blink', rune:'◎', points:spiral()},
  {name:'square', spell:'meteor', rune:'□', points:[[20,20],[80,20],[80,80],[20,80],[20,20]]},
  {name:'v-shape', spell:'lifedrain', rune:'∨', points:[[5,5],[50,95],[95,5]]},
  {name:'wave', spell:'beam', rune:'∿', points:[[0,50],[25,12],[50,50],[75,88],[100,50]]},
];

function circle(){return Array.from({length:25},(_,i)=>{const a=-Math.PI/2+i*Math.PI*2/24;return[50+44*Math.cos(a),50+44*Math.sin(a)]})}
function spiral(){return Array.from({length:55},(_,i)=>{const t=i/54*Math.PI*4.2,r=3+i/54*46;return[50+r*Math.cos(t),50+r*Math.sin(t)]})}

function pathLength(points){let total=0;for(let i=1;i<points.length;i++)total+=dist(points[i-1],points[i]);return total}
function dist(a,b){return Math.hypot(b[0]-a[0],b[1]-a[1])}
function resample(points,count=POINTS){if(points.length<2)return points;const interval=pathLength(points)/(count-1);let d=0;const result=[points[0]];let src=points.map(p=>p.slice());for(let i=1;i<src.length;i++){const step=dist(src[i-1],src[i]);if(d+step>=interval){const ratio=(interval-d)/step;const q=[src[i-1][0]+ratio*(src[i][0]-src[i-1][0]),src[i-1][1]+ratio*(src[i][1]-src[i-1][1])];result.push(q);src.splice(i,0,q);d=0}else d+=step}while(result.length<count)result.push(src.at(-1).slice());return result.slice(0,count)}
function indicativeAngle(points){return Math.atan2(points[0][1]-centroid(points)[1],points[0][0]-centroid(points)[0])}
function centroid(points){return points.reduce((a,p)=>[a[0]+p[0]/points.length,a[1]+p[1]/points.length],[0,0])}
function rotate(points,angle){const c=centroid(points),cos=Math.cos(angle),sin=Math.sin(angle);return points.map(p=>{const x=p[0]-c[0],y=p[1]-c[1];return[x*cos-y*sin+c[0],x*sin+y*cos+c[1]]})}
function scaleAndTranslate(points){const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]),w=Math.max(...xs)-Math.min(...xs)||1,h=Math.max(...ys)-Math.min(...ys)||1;const scaled=points.map(p=>[p[0]*(SIZE/w),p[1]*(SIZE/h)]);const c=centroid(scaled);return scaled.map(p=>[p[0]+SIZE/2-c[0],p[1]+SIZE/2-c[1]])}
function normalize(points){const sampled=resample(points);const angle=indicativeAngle(sampled);return scaleAndTranslate(rotate(sampled,-angle))}
function pathDistance(a,b){return a.reduce((sum,p,i)=>sum+dist(p,b[i]),0)/a.length}
function closedRune(points){
  const length=pathLength(points),closure=dist(points[0],points.at(-1));
  if(closure/length>.11)return null;
  const sampled=resample(points,64),turns=[];for(let i=0;i<sampled.length;i++){const a=[sampled[i][0]-sampled[(i+sampled.length-2)%sampled.length][0],sampled[i][1]-sampled[(i+sampled.length-2)%sampled.length][1]],b=[sampled[(i+2)%sampled.length][0]-sampled[i][0],sampled[(i+2)%sampled.length][1]-sampled[i][1]],denom=Math.hypot(...a)*Math.hypot(...b);turns.push(denom>0&&Math.acos(Math.max(-1,Math.min(1,(a[0]*b[0]+a[1]*b[1])/denom)))>.78)}
  let count=0;for(let i=0;i<turns.length;i++)if(turns[i]&&!turns[(i+turns.length-1)%turns.length])count++;
  if(count<2.5)return'circle';if(count<4)return'triangle';if(count<5)return'square';return null;
}
function distanceAtAngle(points,template,angle){return pathDistance(rotate(points,angle),template)}
function bestDistance(points,template){let lo=-ANGLE_RANGE,hi=ANGLE_RANGE;while(hi-lo>ANGLE_PRECISION){const x1=lo+(hi-lo)*.382,x2=lo+(hi-lo)*.618;if(distanceAtAngle(points,template,x1)<distanceAtAngle(points,template,x2))hi=x2;else lo=x1}return Math.min(distanceAtAngle(points,template,lo),distanceAtAngle(points,template,hi))}
const prepared=templates.map(t=>({...t,normalized:normalize(t.points)}));

export class GestureRecognizer {
  recognize(raw){
    if(!raw||raw.length<6||pathLength(raw)<34)return{name:'unknown',spell:null,score:0,rune:'?'};
    if(dist(raw[0],raw.at(-1))/pathLength(raw)>.86){const line=prepared.find(item=>item.name==='line');return{name:'line',spell:line.spell,score:.92,rune:line.rune}}
    const closed=closedRune(raw);if(closed){const template=prepared.find(item=>item.name===closed);return{name:closed,spell:template.spell,score:.92,rune:template.rune}}
    const points=normalize(raw);let winner=null,score=Infinity;
    for(const item of prepared){const d=bestDistance(points,item.normalized);if(d<score){score=d;winner=item}}
    const confidence=Math.max(0,1-score/(SIZE*.42));
    if(!winner||confidence<.48)return{name:'unknown',spell:null,score:confidence,rune:'?'};
    return{name:winner.name,spell:winner.spell,score:confidence,rune:winner.rune};
  }
  get templates(){return templates.map(({name,spell,rune})=>({name,spell,rune}))}
}
