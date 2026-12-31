const { createMainView } = require('../../../utils/main-view');
const profile=require('../../../services/profile');
const overlayMotion=require('../../../utils/overlay-motion');
const contacts=require('../../../utils/contact-details');
const form=require('../../../utils/profile-form');
const historyStore=require('../../../utils/browse-history');
const designs=require('../../../services/designs');
const materials=require('../../../services/materials');
const auth = require('../../../utils/auth');
const session = require('../../../utils/session');
const designAccess = require('../../../utils/design-access');
const favorites = require('../../../services/favorites');
const { updateMainLayout } = require('../../../utils/main-layout');
const { createTapGate } = require('../../../utils/tap-gate');
const { getAppVersion } = require('../../../utils/app-version');
const guest = { loggedIn: false, verified: false, checking: false, canViewDesigns: false, userLabel: '', userId: '', accountCode:'', counts: null, total: null, error: '', requestId: '',region:[],gender:'undisclosed',maskedPhone:'',phoneProvided:false,contactPhoneValid:false,contactCompleted:false,profileCompleted:false,draftRegion:[],draftGenderIndex:0,draftPhone:'',phoneChanged:false };
const token = () => session.getSession()?.token || '';
const definition = {
  data: { ...guest, mainTop: 88, safeBottom: 0, appVersion: '', authBusy: false, message: '', editorOpen: false, editorMounted:false,editorClosing:false,menuMounted:false,menuClosing:false,menuView:'', draftAvatar: '', draftNickname: '', fieldErrors:form.emptyErrors(),formError:'',nicknameRejected:false,editorScrollTarget:'', avatarBusy:false,avatarSupported:false,avatarUrl:'',profileNickname:'',profileLoaded:false,saveBusy:false,saveUnknown:false,sceneCount:null,menuPanel:'',historyItems:[],genderLabels:['不透露','男','女'] },
  onLoad() {
    updateMainLayout(this); this.avatarSequence = 0; this.setData({ appVersion: getAppVersion(wx), avatarSupported: !!(wx.canIUse && wx.canIUse('button.open-type.chooseAvatar')) });
    this.sequence = 0; this.authWorking = false; this.identityToken = token(); this.versionTapGate = createTapGate({ threshold: 5, windowMs: 3000 });
    this.unsubscribe = session.subscribe(() => { const next = token(); if (next === this.identityToken) return; this.identityToken = next; const overlayReset=overlayMotion.reset(this,['editor','menu']); this.sequence++; this.avatarSequence++; this.saveOperation=null; this.resumeEditor=false; this.editorIdentity=''; this.setData({ ...guest, ...overlayReset, saveBusy:false,saveUnknown:false,menuView:'', loggedIn: !!next, message: '', editorOpen: false, draftAvatar: '', draftNickname: '', fieldErrors:form.emptyErrors(),formError:'',nicknameRejected:false,editorScrollTarget:'', avatarBusy: false, avatarUrl:'',profileNickname:'', menuPanel:'', historyItems:[], profileLoaded:false }); this.syncDesignAccess(); if (this.visible && next && !this.authWorking) this.refresh(); });
  },
  onShow() { this.visible = true; this.identityToken = token(); if(this.saveOperation && this.saveOperation.identity===token()){return this.settleSave();} if(this.resumeEditor && this.data.editorOpen && this.editorIdentity===token()){this.resumeEditor=false;return;} this.resumeEditor=false;this.setData({ authBusy: this.authWorking, message: '' }); return this.refresh(); },
  onHide() { this.visible = false; this.versionTapGate?.reset(); this.sequence++; if(this.data.editorOpen && this.editorIdentity===token()){this.resumeEditor=true;if(!this.data.active){this.avatarSequence++;this.setData({avatarBusy:false});}return;} this.resumeEditor=false;this.avatarSequence++; this.setData({ ...guest, ...overlayMotion.reset(this,['editor','menu']),menuView:'', avatarUrl:'',profileNickname:'',profileLoaded:false, menuPanel:'', historyItems:[], message: '', editorOpen: false, draftAvatar: '', draftNickname: '', avatarBusy: false }); },
  onUnload() { this.versionTapGate?.reset(); overlayMotion.reset(this,['editor','menu']); this.visible = false; this.sequence++; this.avatarSequence++; if (this.unsubscribe) this.unsubscribe(); },
  onResize() { updateMainLayout(this); },
  async refresh() {
    // 系统选择器返回或收藏通知不能覆盖尚未提交的自愿资料草稿。
    if(this.data.editorOpen)return;
    const saved = token(), seq = ++this.sequence; this.setData({ ...guest, loggedIn: !!saved, checking: !!saved });
    if (!saved) { wx.stopPullDownRefresh(); return; }
    const current = () => this.visible && seq === this.sequence && token() === saved;
    try { const result = await favorites.me(); if (current()) {this.setData({ verified: true, ...result });this.loadProfile(saved,seq);this.syncDesignAccess();} }
    catch (e) { if (current()) this.setData({ error: e.message || '会话校验失败，请重试', requestId: e.requestId || '' }); }
    finally { if (current()) this.setData({ checking: false }); if (this.visible) wx.stopPullDownRefresh(); }
  },
  async onLogin() {
    if (this.authWorking) return; this.authWorking = true; this.setData({ authBusy: true, error: '', message: '' });
    try { await auth.login(); if (this.visible) await this.refresh(); }
    catch (e) { if (this.visible && !token()) this.setData({ error: e.message || '微信登录失败', requestId: e.requestId || '' }); }
    finally { this.authWorking = false; if (this.visible) this.setData({ authBusy: false }); }
  },
  onPasswordLogin() { if (this.authWorking) return; wx.navigateTo({ url: '/pages/login/index?mode=password' }); },
  async onLogout() {
    if (this.authWorking) return; this.authWorking = true; this.sequence++; this.setData({ authBusy: true, error: '', message: '' });
    try { await auth.logout(); if (this.visible && !token()) {this.setData({ ...guest, message: '已退出登录' });} }
    catch (e) { if (this.visible && !token()) this.setData({ ...guest, error: e.message, requestId: e.requestId || '' }); }
    finally { this.authWorking = false; if (this.visible) this.setData({ authBusy: false }); }
  },
  async loadProfile(saved,seq) {try{const result=await profile.read();if(!this.visible||saved!==token()||seq!==this.sequence)return;this.profileAvatarVersion=result.avatarVersion||null;this.setData({userLabel:result.displayName||'微信用户',profileNickname:result.displayName||'',profileLoaded:true,accountCode:typeof result.accountCode==='string'&&/^\d{6}$/.test(result.accountCode)?result.accountCode:'',region:result.region||[],gender:result.gender||'undisclosed',maskedPhone:result.maskedPhone||'',phoneProvided:!!result.phoneProvided,contactPhoneValid:result.contactPhoneValid===true,contactCompleted:contacts.contactComplete(result),profileCompleted:!!result.profileCompleted});if(this.pendingGuideEdit){this.pendingGuideEdit=false;this.onOpenEditor();}if(result.avatarVersion){const url=await profile.avatar(result.avatarVersion);if(this.visible&&saved===token()&&seq===this.sequence)this.setData({avatarUrl:url});}}catch(e){if(this.visible&&saved===token())this.setData({message:e.message});}},
  onEntryOptions(options){if(options.editRequest&&options.editRequest!==this.lastEditRequest){this.lastEditRequest=options.editRequest;this.pendingGuideEdit=true;if(this.visible&&this.data.profileLoaded){this.pendingGuideEdit=false;this.onOpenEditor();}}},
  onRegionChange(e){try{const region=contacts.contactRegion(e.detail.value);this.setData({draftRegion:region,'fieldErrors.region':'',formError:''});}catch(_){this.setData({'fieldErrors.region':'请选择所在地区'});}},
  onClearRegion(){this.setData({draftRegion:[],'fieldErrors.region':'',formError:''});},
  onGenderChange(e){const n=Number(e.detail.value);if(Number.isInteger(n)&&n>=0&&n<3)this.setData({draftGenderIndex:n,'fieldErrors.gender':'',formError:''});},
  onPhoneInput(e){const value=String(e.detail.value||'');this.setData({draftPhone:value,phoneChanged:true,'fieldErrors.phone':this.data.fieldErrors.phone?form.phoneError(value):'',formError:''});},
  onPhoneBlur(){if(this.data.phoneChanged||!this.data.contactPhoneValid)this.setData({'fieldErrors.phone':form.phoneError(this.data.draftPhone)});},
  onClearPhone(){this.setData({draftPhone:'',phoneChanged:true,'fieldErrors.phone':'',formError:''});},
  onCopyCode(){const code=this.data.accountCode;if(!this.data.verified||!token()||!/^\d{6}$/.test(code))return;wx.setClipboardData({data:code,success:()=>wx.showToast({title:'编号已复制',icon:'success'}),fail:()=>this.setData({message:'编号暂未复制，请重试'})});},
  syncDesignAccess(){const allowed=designAccess.canViewDesigns();this.setData({canViewDesigns:allowed});if(allowed)this.loadSceneCount();else if(this.data.sceneCount!==null)this.setData({sceneCount:null});},
  async loadSceneCount(){if(!designAccess.canViewDesigns()){if(this.data.sceneCount!==null)this.setData({sceneCount:null});return;}try{const r=await designs.catalog('plans');if(this.visible&&designAccess.canViewDesigns())this.setData({sceneCount:r.scenes.length});}catch(_){if(this.visible)this.setData({sceneCount:null});}},
  onScenes(){if(!designAccess.canViewDesigns())return;this.emitSection('plans');},
  onConsultError(){this.setData({message:'微信客服暂未可用，请稍后再试'});},
  onVersionTap() { if (!this.versionTapGate?.tap()) return; try { const app = getApp(); if (typeof app.requestManualUpdate === 'function') return app.requestManualUpdate(); } catch (_) {} wx.showToast({ title: '更新功能暂不可用', icon: 'none' }); },
  onMenu(e){const name=e.currentTarget.dataset.panel;if(!['history','privacy','about'].includes(name))return;const canView=designAccess.canViewDesigns();overlayMotion.open(this,'menu',{menuPanel:name,menuView:name,historyItems:name==='history'?historyStore.list().filter(row=>row.type!=='plans'||canView).map(row=>({...row,key:row.type+':'+row.id,coverUrl:'',coverFailed:false,coverLoading:true})):[]});if(name==='history')this.loadHistoryCovers();},
  async loadHistoryCovers(){
    const saved=token(),seq=this.historySequence=(this.historySequence||0)+1,rows=this.data.historyItems.slice();
    if(this.historyCoverIdentity!==saved){this.historyCoverIdentity=saved;this.historyCoverCache=new Map();}
    const keys=new Set(rows.map(row=>row.type+':'+row.id));for(const key of this.historyCoverCache.keys())if(!keys.has(key))this.historyCoverCache.delete(key);
    const current=()=>this.viewReady&&this.data.menuPanel==='history'&&seq===this.historySequence&&saved===token();
    let next=0;
    await Promise.all(Array.from({length:Math.min(3,rows.length)},async()=>{
      while(next<rows.length&&current()){
        const row=rows[next++],key=row.type+':'+row.id,cached=this.historyCoverCache.get(key);
        let coverUrl='',available=false;
        try{
          if(cached&&Date.now()-cached.at<60000){coverUrl=cached.url;available=true;}
          else{
            if(row.type==='plans'&&!designAccess.canViewDesigns())continue;
            const detail=row.type==='materials'?await materials.detail(row.id):await designs.detail('plans',row.id);
            coverUrl=row.type==='materials'?(detail.cover?.imageUrl||detail.media.find(file=>file.kind==='image')?.imageUrl||''):(detail.coverUrl||'');
            available=true;
          }
        }catch(_){}
        if(!current())return;
        if(available)this.historyCoverCache.set(key,{url:coverUrl,at:Date.now()});
        const index=this.data.historyItems.findIndex(item=>item.type===row.type&&item.id===row.id);
        if(index>=0)this.setData({['historyItems['+index+'].coverUrl']:coverUrl,['historyItems['+index+'].coverLoading']:false});
      }
    }));
  },
  onHistoryImageError(e){const index=this.data.historyItems.findIndex(row=>row.type===e.currentTarget.dataset.type&&row.id===e.currentTarget.dataset.id);if(index>=0)this.setData({['historyItems['+index+'].coverFailed']:true});},
  onCloseMenu(){this.historySequence=(this.historySequence||0)+1;overlayMotion.close(this,'menu',{menuPanel:''},{menuView:'',historyItems:[]});},
  onAboutSection(e){const section=e.currentTarget.dataset.section;if(!['materials','plans'].includes(section))return;if(section==='plans'&&!designAccess.canViewDesigns())return;this.onCloseMenu();this.emitSection(section);},
  onHistoryOpen(e){const row=this.data.historyItems.find(x=>x.type===e.currentTarget.dataset.type&&x.id===e.currentTarget.dataset.id);if(row){this.onCloseMenu();this.emitDetail(row.type,row.id,row.title);}},
  onHistoryRemove(e){const {type,id}=e.currentTarget.dataset;historyStore.remove(type,id);if(this.historyCoverCache)this.historyCoverCache.delete(type+':'+id);this.setData({historyItems:this.data.historyItems.filter(row=>row.type!==type||row.id!==id)});},
  onHistoryClear(){try{historyStore.clear();this.historySequence=(this.historySequence||0)+1;if(this.historyCoverCache)this.historyCoverCache.clear();this.setData({historyItems:[]});}catch(_){this.setData({message:'本机记录暂未清除，请重试'});}},
  onPrivacyContract(){if(wx.openPrivacyContract)wx.openPrivacyContract({fail:()=>this.setData({message:'微信平台隐私指引暂未打开，请稍后重试'})});},
  onManageProfile(){this.onCloseMenu();this.onOpenEditor();},
  locateField(field){
    if(!Object.prototype.hasOwnProperty.call(form.emptyErrors(),field))return;
    this.setData({editorScrollTarget:''},()=>wx.nextTick(()=>{
      if(this.viewReady&&this.data.editorOpen)this.setData({editorScrollTarget:'profile-field-'+field});
    }));
  },
  showSaveError(error){
    const located=form.serverField(error);
    if(located){this.setData({['fieldErrors.'+located.field]:located.message,formError:'',...(located.field==='phone'?{phoneChanged:true}:{}),...(located.field==='nickname'?{nicknameRejected:true}:{})});wx.hideKeyboard({fail(){}});this.locateField(located.field);}
    else this.setData({formError:error.message||'资料未保存，请重试'});
  },
  async onSaveProfile(){
    if(!this.data.editorOpen||this.data.editorClosing||this.data.saveBusy||this.data.avatarBusy||this.saveOperation)return;
    const errors=form.validate(this.data),first=Object.keys(errors).find(field=>errors[field]);
    this.setData({fieldErrors:errors,formError:''});
    if(first){wx.hideKeyboard({fail(){}});this.locateField(first);return;}
    const nickname=this.data.draftNickname.trim().normalize('NFC');
    const details={region:this.data.draftRegion,gender:['undisclosed','male','female'][this.data.draftGenderIndex]};
    if(this.data.phoneChanged||!this.data.contactPhoneValid)details.contactPhone=contacts.contactPhone(this.data.draftPhone);
    const operation={identity:token(),state:'pending',nickname,details,avatar:!!this.data.draftAvatar,previousAvatar:this.profileAvatarVersion||null};
    this.saveOperation=operation;this.setData({saveBusy:true,saveUnknown:false});
    try{
      const result=await profile.save(nickname,this.data.draftAvatar,details);
      if(!contacts.contactComplete(result))throw Error('保存回包未确认完整资料');
      operation.state='success';
    }catch(e){operation.error=e;operation.state=[400,401,403,413,422].includes(e.status)?'rejected':'unknown';}
    if(this.viewReady&&this.visible&&this.saveOperation===operation&&operation.identity===token())return this.settleSave();
  },
  async settleSave(){
    const op=this.saveOperation;
    if(!op||op.identity!==token())return;
    if(op.state==='pending'){this.setData({saveBusy:true});return;}
    if(op.state==='unknown'){
      this.setData({saveBusy:true,saveUnknown:true,formError:'保存结果尚未确认，请读取已保存资料核对。不会自动重复提交。',message:this.data.editorOpen?'':'资料保存结果待核对，请打开个人资料查看。'});
      return this.onCheckSavedProfile();
    }
    if(op.state==='rejected'){this.saveOperation=null;this.setData({saveBusy:false,saveUnknown:false});this.showSaveError(op.error);return;}
    this.saveOperation=null;this.resumeEditor=false;this.setData({saveBusy:false,saveUnknown:false,contactCompleted:true});
    this.onCloseEditor();this.triggerEvent('profilesaved',{contactCompleted:true});
    await this.refresh();if(this.visible&&op.identity===token())this.setData({message:'资料已保存'});
  },
  async onCheckSavedProfile(){
    const op=this.saveOperation;
    if(!op||op.state!=='unknown'||op.checking||op.identity!==token())return;
    op.checking=true;
    try{
      const result=await profile.read();
      if(!this.visible||this.saveOperation!==op||op.identity!==token())return;
      // 脱敏电话及头像版本不能证明本次上传写入成功；这两类未知结果继续保守待确认。
      const same=!op.details.contactPhone&&!op.avatar&&result.displayName===op.nickname&&JSON.stringify(result.region)===JSON.stringify(op.details.region)&&result.gender===op.details.gender&&contacts.contactComplete(result);
      if(same){op.state='success';return this.settleSave();}
      this.setData({formError:'已读取服务器资料，仍无法确认本次保存。草稿已保留，请稍后再次核对，勿重复提交。'});
    }catch(_){if(this.visible&&this.saveOperation===op&&op.identity===token())this.setData({formError:'暂未读回已保存资料，请恢复网络后再次核对。草稿已保留。'});}
    finally{op.checking=false;}
  },

  onValidate() { if (!this.authWorking && !this.data.checking) return this.refresh(); },
  onPullDownRefresh() { return this.refresh(); },
  onFavorites() { wx.navigateTo({ url: '/pages/favorites/index' }); },
  onOpenEditor() {
    if (!this.data.loggedIn) return this.onLogin();
    if (!this.data.verified) { this.setData({ error: '个人资料暂未加载，请稍后重试' }); return; }
    if(!this.data.profileLoaded){this.setData({error:'个人资料暂未加载，请重试'});return;}
    this.editorIdentity=token();
    overlayMotion.open(this,'editor',{ editorOpen: true, draftAvatar: '', draftNickname:this.data.profileNickname, draftRegion:[...this.data.region],draftGenderIndex:Math.max(0,['undisclosed','male','female'].indexOf(this.data.gender)),draftPhone:'',phoneChanged:false,fieldErrors:form.emptyErrors(),formError:'',nicknameRejected:false,editorScrollTarget:'' });
    this.editorBaseline=this.editorDraftKey();this.triggerEvent('profileediting');
  },
  onCloseEditor() { if(this.data.saveBusy&&!this.data.saveUnknown||!this.data.editorOpen)return;this.avatarSequence++; overlayMotion.close(this,'editor',{editorOpen:false,avatarBusy:false},{draftAvatar:'',draftNickname:'',draftRegion:[],draftGenderIndex:0,draftPhone:'',phoneChanged:false,fieldErrors:form.emptyErrors(),formError:'',nicknameRejected:false,editorScrollTarget:''}); },
  editorDraftKey(){return JSON.stringify([this.data.draftAvatar,this.data.draftNickname,this.data.draftRegion,this.data.draftGenderIndex,this.data.draftPhone,this.data.phoneChanged]);},
  onEditorMask(){if(this.data.saveBusy)return;if(this.editorBaseline!==this.editorDraftKey()){this.setData({formError:'未保存的资料已保留；如需放弃，请点击取消。'});return;}this.onCloseEditor();},
  onSheetTap() {},
  onNicknameInput(event) { const value=String(event.detail.value||''),changed=value!==this.data.draftNickname;this.setData({draftNickname:value,nicknameRejected:changed?false:this.data.nicknameRejected,'fieldErrors.nickname':!changed&&this.data.nicknameRejected?'请修改昵称后再试':form.nicknameError(value),formError:''}); },
  onNicknameReview(event) { if(event.detail.pass===false)this.setData({nicknameRejected:true,'fieldErrors.nickname':'请修改昵称后再试'}); },
  async onChooseAvatar(event) {
    if (!this.viewReady || !this.data.active || !this.data.editorOpen || !session.getSession()?.verified) return;
    const path = event.detail.avatarUrl, identity = token(), seq = ++this.avatarSequence;
    const current = () => this.viewReady && this.data.active && this.data.editorOpen && token() === identity && seq === this.avatarSequence;
    this.setData({ avatarBusy: true, 'fieldErrors.avatar':'',formError:'' });
    try {
      if (typeof path !== 'string' || !/^(wxfile:\/\/|https?:\/\/(?:tmp|usr)\/|file:\/\/|\/tmp\/)/.test(path)) throw Error('请选择微信提供的本地头像');
      const fsm = wx.getFileSystemManager();
      const info = await new Promise((resolve, reject) => fsm.getFileInfo({ filePath: path, success: resolve, fail: reject }));
      if (!Number.isSafeInteger(info.size) || info.size < 12 || info.size > 2 * 1024 * 1024) throw Error('请选择不超过2MB的图片');
      const head = await new Promise((resolve, reject) => fsm.readFile({ filePath: path, position: 0, length: 12, success: r => resolve(new Uint8Array(r.data)), fail: reject }));
      const png = [137,80,78,71,13,10,26,10].every((b,i) => head[i] === b), jpg = head[0] === 255 && head[1] === 216 && head[2] === 255, webp = String.fromCharCode(...head.slice(0,4)) === 'RIFF' && String.fromCharCode(...head.slice(8,12)) === 'WEBP';
      if (!png && !jpg && !webp) throw Error('头像仅支持PNG、JPEG或WebP图片');
      await new Promise((resolve, reject) => wx.getImageInfo({ src: path, success: resolve, fail: reject }));
      const compressed=await new Promise((resolve,reject)=>wx.compressImage({src:path,quality:85,compressedWidth:512,compressedHeight:512,success:r=>resolve(r.tempFilePath),fail:reject}));
      if (current()) this.setData({ draftAvatar: compressed });
    } catch (e) { if (current()) this.setData({ 'fieldErrors.avatar': e.message || '头像暂未读取，请重新选择' }); }
    finally { if (current()) this.setData({ avatarBusy: false }); }
  }
};

Component(createMainView('profile', definition));
