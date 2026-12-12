import {createApp} from 'vue';
import {ElButton,ElInput,ElForm,ElFormItem,ElAlert,ElMenu,ElMenuItem,ElTag,ElCard,ElSelect,ElOption,ElInputNumber,ElTable,ElTableColumn,ElPagination,ElDialog,ElSwitch,ElCheckbox,ElRadioGroup,ElRadioButton,ElProgress,ElCollapse,ElCollapseItem,ElSlider,ElDatePicker,ElLoading} from 'element-plus';
import 'element-plus/dist/index.css';
import App from './App.vue';
import {router} from './router/index.js';
import './styles/main.css';
const app=createApp(App);for(const component of [ElButton,ElInput,ElForm,ElFormItem,ElAlert,ElMenu,ElMenuItem,ElTag,ElCard,ElSelect,ElOption,ElInputNumber,ElTable,ElTableColumn,ElPagination,ElDialog,ElSwitch,ElCheckbox,ElRadioGroup,ElRadioButton,ElProgress,ElCollapse,ElCollapseItem,ElSlider,ElDatePicker])app.component(component.name,component);app.directive('loading',ElLoading.directive);app.use(router).mount('#app');
