Component({
 properties:{active:{type:String,value:'home'}},
 data:{safeBottom:0,items:[{key:'home',label:'首页',icon:'首页'},{key:'materials',label:'选材',icon:'材料'},{key:'plans',label:'灵感',icon:'灵感'},{key:'profile',label:'我的',icon:'我的'}]},
 lifetimes:{attached(){this.updateSafeArea();}},pageLifetimes:{resize(){this.updateSafeArea();}},
 methods:{updateSafeArea(){const v=require('../../utils/viewport').viewport();this.setData({safeBottom:v.safeBottom,safeLeft:v.safeLeft,safeRight:v.safeRight});},onSelect(event){const key=event.currentTarget.dataset.key;if(this.data.items.some(item=>item.key===key))this.triggerEvent('select',{key,at:Date.now()});}}
});
