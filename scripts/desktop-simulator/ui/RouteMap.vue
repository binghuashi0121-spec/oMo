<script setup>
import { computed, ref, onMounted, onUnmounted, watch } from 'vue';
import Icon from '@/components/AppIcon.vue';
import car from '@car';
import routes from '../routes.js';

const props=defineProps({ s:Object, proposal:Object, picking:String });
const emit=defineEmits(['choose']);
const panel=ref(null), w=ref(800), h=ref(410), zoom=ref(1);
const offset=ref({x:0,y:0}), cursor=ref(null);
let observer, drag;
onMounted(()=>{
  observer=new ResizeObserver(([item])=>{
    w.value=Math.max(1,item.contentRect.width);
    h.value=Math.max(1,item.contentRect.height);
  });
  observer.observe(panel.value);
});
onUnmounted(()=>observer?.disconnect());
function center() { offset.value={x:0,y:0};zoom.value=1;cursor.value=null; }
watch(()=>props.s.run,center);
watch(()=>props.picking,()=>{cursor.value=null;});
const box=computed(()=>{
  const points=props.s.site.points;
  const longs=points.map(p=>p.longitude), lats=points.map(p=>p.latitude);
  const lat=(Math.min(...lats)+Math.max(...lats))/2, lon=(Math.min(...longs)+Math.max(...longs))/2;
  const dy=6371000*Math.PI/180, dx=dy*Math.cos(lat*Math.PI/180);
  const width=(Math.max(...longs)-Math.min(...longs))*dx, height=(Math.max(...lats)-Math.min(...lats))*dy;
  const k=Math.max(0.1,Math.min((w.value-162)/width,(h.value-106)/height))*zoom.value;
  return {lat,lon,dx,dy,k,cx:w.value/2+offset.value.x*k,cy:h.value/2+offset.value.y*k};
});
const scale=computed(()=>[5,10,20,30,50,100,200,500,1000].filter(x=>x*box.value.k<=100).at(-1)||5);
function xy(p) {
  const {lon,lat,dx,dy,k,cx,cy}=box.value;
  return [cx+(p.longitude-lon)*dx*k,cy-(p.latitude-lat)*dy*k];
}
function coords(x,y) {
  const {lon,lat,dx,dy,k,cx,cy}=box.value;
  return routes.point(lon+(x-cx)/k/dx,lat-(y-cy)/k/dy);
}
function pixels(points) {return points.map(p=>xy(p).map(x=>x.toFixed(2)).join(',')).join(' ');}
function moveTo(p) {return 'translate('+xy(p).join(' ')+')';}
function focusCar() {
  const {lon,lat,dx,dy}=box.value,p=props.s.vehicle.point;
  offset.value={x:(lon-p.longitude)*dx,y:(p.latitude-lat)*dy};
}
function changeZoom(ratio) { zoom.value=Math.min(6,Math.max(.3,zoom.value*ratio)); }
function choose(p) {
  if (!props.picking || !p) return;
  cursor.value=null;
  emit('choose',p);
}
function down(e) {
  if (e.button !== 0) return;
  e.currentTarget.setPointerCapture(e.pointerId);
  drag={x:e.clientX,y:e.clientY,start:offset.value,moved:false};
}
function move(e) {
  if (!drag) return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if (!drag.moved && Math.hypot(dx,dy)<5) return;
  drag.moved=true;
  const clamp=x=>Math.min(1300,Math.max(-1300,x));
  offset.value={x:clamp(drag.start.x+dx/box.value.k),y:clamp(drag.start.y+dy/box.value.k)};
}
function up(e) {
  if(drag && !drag.moved && props.picking) {
    const rect=e.currentTarget.getBoundingClientRect();
    choose(coords(e.clientX-rect.left,e.clientY-rect.top));
  }
  drag=null;
}
function key(e) {
  if(!props.picking)return;
  const delta=({ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]})[e.key];
  if(delta){
    e.preventDefault();
    const [x,y]=xy(cursor.value||props.s.vehicle.point);
    cursor.value=coords(x+delta[0]*(e.shiftKey?20:5),y+delta[1]*(e.shiftKey?20:5));
  }
  if(e.key==='Enter'){e.preventDefault();choose(cursor.value||props.s.vehicle.point);}
}
const activeRoute=computed(()=>props.proposal||props.s.route);
const marker=computed(()=>props.s.vehicle.point);
const destination=computed(()=>{
  const r=activeRoute.value;
  return r && r.mode!=='preset' && r.remaining.length ? r.destination : null;
});
const entrance=computed(()=>{
  const r=activeRoute.value;
  return r?.entry && r.remaining.length && routes.distanceMeters(r.remaining[0],r.entry)<.001 &&
    routes.distanceMeters(r.entry,marker.value)>2 ? r.entry : null;
});
const recommendation=computed(()=>{
  const r=props.proposal;
  return r?.entry && routes.distanceMeters(r.entry,r.recommended)>2 && routes.distanceMeters(r.recommended,marker.value)>2 ? r.recommended : null;
});
const markers=computed(()=>{
  const points=props.s.site.points;
  const indexes=props.s.site.loop?[0,2,4,6]:[0,3,6,9,points.length-1];
  return indexes.map(i=>({i,p:points[i]}));
});
const visible=computed(()=>{
  const [x,y]=xy(marker.value);
  return x>=12 && x<=w.value-12 && y>=12 && y<=h.value-12;
});
</script>
<template>
  <div class="geo" ref="panel">
    <svg class="geo-map" :class="{pick:picking}" :viewBox="'0 0 '+w+' '+h"
      :role="picking?'application':'img'" :tabindex="picking?0:-1"
      :aria-label="picking?'选择'+picking+'，按方向键移动，回车确定':'本地路线简图与模拟车位置'"
      @keydown="key" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="drag=null">
      <defs>
        <pattern id="grid" patternUnits="userSpaceOnUse" :width="scale*box.k" :height="scale*box.k" :x="box.cx" :y="box.cy">
          <path :d="'M0 '+scale*box.k+'V0 H'+scale*box.k" fill="none" stroke="#d3e0db" stroke-width="1"/>
          <circle r="1.8" fill="#c3d2cc"/>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#grid)"/>
      <g stroke-linejoin="round" stroke-linecap="round" fill="none">
        <polyline :points="pixels(s.site.points)" stroke="#fff" stroke-width="15"/>
        <polyline :points="pixels(s.site.points)" stroke="#afc7bf" stroke-width="8"/>
        <polyline v-if="activeRoute?.remaining.length" :points="pixels([marker,...activeRoute.remaining])" stroke="white" stroke-width="8"/>
        <polyline v-if="s.trace.length>1" :points="pixels([...s.trace,marker])" stroke="#216c86" stroke-width="6"/>
        <polyline v-if="activeRoute?.remaining.length" :points="pixels([marker,...activeRoute.remaining])" stroke="white" stroke-width="4.5" stroke-dasharray="10 7"/>
        <polyline v-if="activeRoute?.remaining.length" :points="pixels([marker,...activeRoute.remaining])" stroke="#df5a21" stroke-width="3.5" stroke-dasharray="10 7"/>
      </g>
      <g v-for="node in markers" :key="node.i" :transform="moveTo(node.p)" class="geo-node">
        <circle r="5" fill="#fff" stroke="#66877e" stroke-width="2"/>
        <text v-if="routes.distanceMeters(node.p,marker)*box.k>44 && (!destination || routes.distanceMeters(node.p,destination)*box.k>38) && (!entrance || routes.distanceMeters(node.p,entrance)*box.k>38)" text-anchor="middle" :y="node.p.latitude>box.lat?-14:24">{{ 'P'+(node.i+1) }}</text>
      </g>
      <g v-if="recommendation" :transform="moveTo(recommendation)" class="geo-node">
        <circle r="7" fill="white" stroke="#27694f" stroke-dasharray="3 2" stroke-width="2"/>
        <text y="-15" text-anchor="middle">推荐</text>
      </g>
      <g v-if="entrance" :transform="moveTo(entrance)" class="geo-node">
        <circle r="7" fill="white" stroke="#27694f" stroke-width="3"/>
        <text y="24" text-anchor="middle">接入</text>
      </g>
      <g v-if="destination" :transform="moveTo(destination)" class="geo-node">
        <path d="M0 0c-5-8-12-15-12-22a12 12 0 1 1 24 0C12-15 5-8 0 0" fill="#bd450e" stroke="white" stroke-width="2"/>
        <circle cy="-22" r="4" fill="white"/>
      </g>
      <g :transform="moveTo(marker)" class="car-marker">
        <circle r="31" fill="#ef5b24" opacity=".14"/>
        <circle r="25" fill="white" stroke="#ee5c24" stroke-width="2"/>
        <image :href="car" x="-25" y="-25" width="50" height="50"/>
        <circle cx="18" cy="-18" r="6" :fill="s.unsafe?'#ac3932':'#247650'" stroke="white" stroke-width="2"/>
      </g>
      <g v-if="picking && cursor" :transform="moveTo(cursor)" stroke="#20252b" stroke-width="2">
        <path d="M-12 0H12M0 -12V12"/><circle r="7" fill="none"/>
      </g>
    </svg>
    <div class="geo-compass" aria-label="上北下南"><b>北</b><svg viewBox="0 0 16 20" width="14" height="17"><path fill="#465f58" d="M8 0 1 19l7-5 7 5z"/></svg></div>
    <div v-if="picking" class="geo-guide">点击地图选择{{ picking }}，拖动可平移</div>
    <div class="geo-tools">
      <button title="放大" aria-label="放大" @click="changeZoom(1.4)" :disabled="zoom>=6">+</button>
      <button title="缩小" aria-label="缩小" @click="changeZoom(1/1.4)" :disabled="zoom<=.3">−</button>
      <button title="定位车辆" aria-label="定位车辆" @click="focusCar"><Icon name="locate"/></button>
      <button title="恢复全景" aria-label="恢复全景" @click="center"><Icon name="layers"/></button>
    </div>
    <button class="geo-off" v-if="!visible" @click="focusCar">车辆在图外，点击定位</button>
    <div class="geo-scale" :style="{width:scale*box.k+'px'}">{{ scale }} 米</div>
    <div class="geo-legend">
      <span><i/>景区路线</span><span v-if="activeRoute"><i class="planned"/>计划行驶</span>
      <span><i class="driven"/>已行驶</span>
    </div>
  </div>
</template>
