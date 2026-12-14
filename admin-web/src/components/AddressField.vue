<script setup>
import {computed,reactive,watch} from 'vue';
import {regions,parseAddress,formatAddress} from '../utils/address-regions.js';
const props=defineProps({modelValue:{type:String,default:''},disabled:{type:Boolean,default:false},maxlength:{type:Number,default:200}});
const emit=defineEmits(['update:modelValue']);
const parts=reactive(parseAddress(props.modelValue));
const cities=computed(()=>regions.find(region=>region.name===parts.province)?.cities||[]);
const prefix=computed(()=>[parts.province,parts.city].filter(Boolean).join(' '));
const remarkMax=computed(()=>Math.max(0,props.maxlength-[...prefix.value].length-(prefix.value?1:0)));
const formatted=computed(()=>formatAddress(parts,props.maxlength));
watch(()=>props.modelValue,value=>{if(value===formatted.value)return;const next=parseAddress(value);parts.province=next.province;parts.city=next.city;parts.remark=next.remark;});
watch(parts,()=>{const value=formatted.value;if(value!==props.modelValue)emit('update:modelValue',value);},{deep:true});
function provinceChanged(){if(!cities.value.includes(parts.city))parts.city='';}
</script>
<template>
  <div class="address-field">
    <el-select v-model="parts.province" filterable clearable :disabled="disabled" placeholder="省 / 直辖市" aria-label="选择省份" @change="provinceChanged">
      <el-option v-for="region in regions" :key="region.name" :label="region.name" :value="region.name"/>
    </el-select>
    <el-select v-model="parts.city" filterable allow-create default-first-option clearable :disabled="disabled" placeholder="城市（可输入）" aria-label="选择或输入城市">
      <el-option v-for="city in cities" :key="city" :label="city" :value="city"/>
    </el-select>
    <el-input v-model="parts.remark" :maxlength="remarkMax" :disabled="disabled" aria-label="详细地址备注" placeholder="街道、门店、商场等详细地址（备注）"/>
    <p class="muted small">最终地址：{{formatted||'未填写'}}（{{[...formatted].length}}/{{maxlength}}）</p>
  </div>
</template>
<style scoped>
.address-field{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;width:100%}
.address-field :deep(.el-input:last-of-type),.address-field p{grid-column:1/-1}
.address-field p{margin:0}
@media(max-width:680px){.address-field{grid-template-columns:1fr}.address-field :deep(.el-input:last-of-type),.address-field p{grid-column:auto}}
</style>
