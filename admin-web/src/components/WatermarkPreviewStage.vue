<script setup>
import {computed,onBeforeUnmount,ref,watch} from 'vue';

const props=defineProps({layout:{type:Object,required:true},position:{type:String,required:true},x:{type:Number,required:true},y:{type:Number,required:true},mode:{type:String,required:true},disabled:Boolean,label:{type:String,default:'水印预览'}});
const emit=defineEmits(['position','drag-start','drag-end','error']);
const dragging=ref(false);
let gesture=null;
const clamp=value=>Math.round(Math.max(0,Math.min(100,value))*100)/100;
const enabled=computed(()=>!props.disabled&&props.mode==='single');
const geometry=computed(()=>props.layout.placement||{left:props.layout.left,top:props.layout.top,width:props.layout.markWidth,height:props.layout.markHeight});
const span=computed(()=>({x:props.layout.width-geometry.value.width,y:props.layout.height-geometry.value.height}));
const coordinates=computed(()=>({left:props.position==='custom'?Math.round(span.value.x*props.x/100):geometry.value.left,top:props.position==='custom'?Math.round(span.value.y*props.y/100):geometry.value.top}));
const coordinateLabel=computed(()=>({x:span.value.x!==0?clamp(coordinates.value.left/span.value.x*100):50,y:span.value.y!==0?clamp(coordinates.value.top/span.value.y*100):50}));
const layerStyle=computed(()=>({width:`${geometry.value.width/props.layout.width*100}%`,height:`${geometry.value.height/props.layout.height*100}%`,left:`${coordinates.value.left/props.layout.width*100}%`,top:`${coordinates.value.top/props.layout.height*100}%`}));
const preciseCrop=computed(()=>!props.layout.placement||(!dragging.value&&coordinates.value.left===geometry.value.left&&coordinates.value.top===geometry.value.top));
const imageSource=computed(()=>preciseCrop.value?props.layout.layerUrl:props.layout.placement.layerUrl);
const imageStyle=computed(()=>{
 const p=props.layout.placement;if(!p)return {};
 if(preciseCrop.value)return {position:'absolute',left:`${(props.layout.left-p.left)/p.width*100}%`,top:`${(props.layout.top-p.top)/p.height*100}%`,width:`${props.layout.markWidth/p.width*100}%`,height:`${props.layout.markHeight/p.height*100}%`};
 return {position:'absolute',left:'50%',top:'50%',width:`${p.imageWidth/p.width*100}%`,height:`${p.imageHeight/p.height*100}%`,transform:`translate(-50%,-50%) rotate(${p.rotation}deg)`,transformOrigin:'center center'};
});
function endGesture(cancel=false){
 if(!gesture)return;
 const previous=gesture;gesture=null;dragging.value=false;
 try{if(previous.target.hasPointerCapture?.(previous.pointerId))previous.target.releasePointerCapture(previous.pointerId);}catch{}
 if(cancel)emit('position',previous.original);
 emit('drag-end');
}
function pointerDown(event){
 if(!enabled.value||event.button!==0||gesture||event.isPrimary===false)return;
 const target=event.currentTarget,rect=target.parentElement?.getBoundingClientRect();
 if(!rect||rect.width<=0||rect.height<=0)return;
 event.preventDefault();target.focus?.();
 const left=coordinates.value.left/props.layout.width*rect.width,top=coordinates.value.top/props.layout.height*rect.height;
 gesture={target,pointerId:event.pointerId,rect,offsetX:event.clientX-rect.left-left,offsetY:event.clientY-rect.top-top,original:{position:props.position,x:props.x,y:props.y}};
 dragging.value=true;try{target.setPointerCapture(event.pointerId);}catch{}
 emit('drag-start');
}
function pointerMove(event){
 if(!gesture||event.pointerId!==gesture.pointerId||!enabled.value)return;
 event.preventDefault();const{rect,offsetX,offsetY}=gesture;
  const availableX=rect.width*span.value.x/props.layout.width,availableY=rect.height*span.value.y/props.layout.height;
  emit('position',{position:'custom',x:availableX!==0?clamp((event.clientX-rect.left-offsetX)/availableX*100):50,y:availableY!==0?clamp((event.clientY-rect.top-offsetY)/availableY*100):50});
}
function pointerEnd(event){if(gesture&&event.pointerId===gesture.pointerId)endGesture(event.type==='pointercancel');}
function keyboard(event){
 if(event.key==='Escape'&&gesture){event.preventDefault();endGesture(true);return;}
 if(!enabled.value||gesture)return;
 const {x:left,y:top}=span.value;
 let x=left!==0?(props.position==='custom'?props.x:coordinates.value.left/left*100):50,y=top!==0?(props.position==='custom'?props.y:coordinates.value.top/top*100):50;
 const step=event.shiftKey?10:1,stepX=Math.sign(left)*step,stepY=Math.sign(top)*step;
 if(event.key==='ArrowLeft')x-=stepX;else if(event.key==='ArrowRight')x+=stepX;else if(event.key==='ArrowUp')y-=stepY;else if(event.key==='ArrowDown')y+=stepY;else if(event.key==='Home'){x=0;y=0;}else if(event.key==='End'){x=100;y=100;}else return;
 event.preventDefault();emit('position',{position:'custom',x:clamp(x),y:clamp(y)});
}
watch(enabled,value=>{if(!value)endGesture();});
onBeforeUnmount(()=>endGesture());
</script>
<template>
 <div class="watermark-stage" :class="{'is-dragging':dragging,'is-tile':mode==='tile'}" :style="{aspectRatio:`${layout.width}/${layout.height}`,maxWidth:`${450*layout.width/layout.height}px`}" :aria-label="label">
  <img class="watermark-stage-base" :src="layout.baseUrl" :alt="label+'本地样图'" draggable="false" @error="emit('error')"/>
  <button v-if="mode==='single'" type="button" class="watermark-stage-mark" :class="{'can-drag':enabled}" :style="layerStyle" :disabled="!enabled" :aria-label="'调整水印位置：横向'+coordinateLabel.x+'%，纵向'+coordinateLabel.y+'%。方向键微调，Shift加速，Home左上对齐，End右下对齐'" @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerEnd" @pointercancel="pointerEnd" @lostpointercapture="pointerEnd" @keydown="keyboard"><img :key="imageSource" :src="imageSource" :style="imageStyle" alt="服务端生成的透明水印图层" draggable="false" @error="emit('error')"/></button>
  <img v-else class="watermark-stage-tile" :src="layout.layerUrl" alt="服务端生成的平铺水印图层" draggable="false" @error="emit('error')"/>
 </div>
</template>
<style scoped>
.watermark-stage{position:relative;width:100%;overflow:hidden;border-radius:10px;background:var(--soft);isolation:isolate;user-select:none}.watermark-stage-base,.watermark-stage-tile{display:block;width:100%;height:100%;object-fit:fill}.watermark-stage-tile{position:absolute;inset:0;pointer-events:none}.watermark-stage-mark{position:absolute;display:block;padding:0;margin:0;border:0;border-radius:2px;background:transparent;min-width:0;min-height:0;touch-action:none;line-height:0}.watermark-stage-mark img{display:block;width:100%;height:100%;pointer-events:none}.watermark-stage-mark.can-drag{cursor:grab;outline:1px dashed rgba(22,77,118,.65);outline-offset:3px}.watermark-stage-mark.can-drag:hover,.watermark-stage-mark:focus-visible{outline:2px solid #165d90;outline-offset:3px}.watermark-stage-mark:focus-visible{box-shadow:0 0 0 5px rgba(255,255,255,.8)}.is-dragging .watermark-stage-mark{cursor:grabbing;outline:2px solid #165d90}.watermark-stage-mark:disabled{opacity:1;cursor:default}.is-tile{touch-action:auto}@media(prefers-reduced-motion:no-preference){.watermark-stage-mark.can-drag:not(:active){transition:outline-color .12s}}
</style>
