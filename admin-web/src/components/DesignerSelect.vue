<script setup>
import {computed} from 'vue';
const props=defineProps({
  modelValue:{type:String,default:''},
  designers:{type:Array,default:()=>[]},
  disabled:{type:Boolean,default:false},
  maxlength:{type:Number,default:40}
});
const emit=defineEmits(['update:modelValue']);
const options=computed(()=>[...new Set(props.designers.map(item=>String(item?.name??'').trim()).filter(Boolean))]);
</script>
<template>
  <el-select
    :model-value="modelValue||''"
    filterable
    allow-create
    default-first-option
    clearable
    :disabled="disabled"
    :maxlength="maxlength"
    aria-label="设计师署名"
    placeholder="选择设计师，或直接输入署名"
    @update:model-value="value=>emit('update:modelValue',value||'')"
  >
    <el-option v-for="name in options" :key="name" :label="name" :value="name"/>
  </el-select>
</template>
<style scoped>
.el-select{width:100%}
</style>
