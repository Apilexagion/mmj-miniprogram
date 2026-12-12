const {openMain}=require('../../utils/main-link');
Page({onLoad(options={}){openMain('materials',{detailType:'materials',detailId:options.id},true);}});
