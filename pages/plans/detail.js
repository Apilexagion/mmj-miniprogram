const {openMain}=require('../../utils/main-link');
Page({onLoad(options={}){openMain('plans',{detailType:'plans',detailId:options.id},true);}});
