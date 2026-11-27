const { createMainView } = require('../../../utils/main-view');
const materials = require('../../../services/materials');
const overlayMotion = require('../../../utils/overlay-motion');
const { updateMainLayout } = require('../../../utils/main-layout');
const cardFavorites = require('../../../utils/card-favorites');
const all = name => ({ id: '', name });
const definition = {
  data: { ...cardFavorites.initial, draftFieldErrors:{category:"",filter1:"",filter2:""},specScrollTarget:"", filter1Values:[],filter2Values:[],draftFilter1Values:[],draftFilter2Values:[],sort:'default', mainTop: 88, safeBottom: 0, railOpen: true, filterOpen: false, filterMounted:false,filterClosing:false, listMode: false, draftCategoryId: '', draftFilter1: '', draftFilter2: '', draftSecondaryIndex: 0, draftFilter1Index: 0, draftFilter2Index: 0, draftFilter1Label: '', draftFilter2Label: '', draftFilter1Options: ['不限'], draftFilter2Options: ['不限'], draftBusy: false, draftError: '', currentCategory: '全部材料', currentBrand: '', selectedFilters: [], keywordInput: '', q: '', primaryId: '', categoryId: '', brandId: '', filter1: '', filter2: '',
    primaryOptions: [all('全部分类')], secondaryOptions: [all('全部子分类')], brandOptions: [all('全部品牌')], primaryIndex: 0, secondaryIndex: 0, brandIndex: 0,
    filter1Options: ['不限'], filter2Options: ['不限'], filter1Index: 0, filter2Index: 0, filter1Label: '', filter2Label: '', filterHint: '',
    items: [], windowFull:false, page: 0, total: 0, hasMore: false, loading: false, loadingMore: false, catalogBusy: false, error: '', requestId: '' },
  ...cardFavorites.methods,
  onLoad(options = {}) { this.sequence = 0; this.draftSequence = 0; this.directory = null; this.pendingPage = null; updateMainLayout(this); this.initCardFavorites('materials'); this.initialCategoryId = ''; if (options.categoryId) { try { this.initialCategoryId = materials.checkId(options.categoryId); } catch (_) {} } },
  onShow() { return this.resumeList(); },
  onHide() { this.visible = false; this.cancelListRead(); this.sequence++; this.draftSequence++; this.pendingPage = null; this.hideCardFavorites(); this.setData({ ...overlayMotion.reset(this,['filter']), filterOpen: false, draftBusy: false, draftFieldErrors:{category:'',filter1:'',filter2:''},specScrollTarget:'' }); },
  onUnload() { overlayMotion.reset(this,['filter']); this.visible = false; this.cancelListRead(); this.sequence++; this.pendingPage = null; this.destroyCardFavorites(); },
  onResize() { updateMainLayout(this); },
  query(page, data = this.data) { const query = { page }; for (const key of ['q','categoryId','brandId'])if(data[key])query[key]=data[key];for(const key of ['filter1Values','filter2Values'])if(data[key].length)query[key]=data[key];query.sort=data.sort;return query; },
  applyCatalog(directory) {
    let { primaryId, categoryId, brandId, filter1, filter2 } = this.data;
    // 首页快捷分类仅复用原筛选逻辑，不改变列表视觉或接口契约。
    if (this.initialCategoryId) {
      const initial = materials.findCategory(directory, this.initialCategoryId);
      if (initial) { primaryId = initial.parentId || initial.id; categoryId = initial.id; }
      this.initialCategoryId = '';
    }
    const primary = directory.categories.find(row => row.id === primaryId);
    if (!primary) { primaryId = ''; categoryId = ''; filter1 = ''; filter2 = ''; }
    else if (categoryId !== primaryId && !primary.children.some(row => row.id === categoryId)) { categoryId = primaryId; filter1 = ''; filter2 = ''; }
    const current = materials.findCategory(directory, categoryId), exactChild = current && current.parentId !== null;
    const filter = exactChild ? directory.filters.find(row => row.categoryId === categoryId) : null;
    const labels = [filter?.filter1Label || '', filter?.filter2Label || ''];
    const options = [labels[0] ? ['不限', ...filter.filter1Values] : ['不限'], labels[1] ? ['不限', ...filter.filter2Values] : ['不限']];
    if (!options[0].slice(1).includes(filter1) || labels[0] !== this.data.filter1Label) filter1 = '';
    if (!options[1].slice(1).includes(filter2) || labels[1] !== this.data.filter2Label) filter2 = '';
    if (!directory.brands.some(row => row.id === brandId)) brandId = '';
    const primaryOptions = [{...all('全部分类'),count:directory.categories.reduce((n,r)=>n+r.count,0)}, ...directory.categories], secondaryOptions = [all('全部子分类'), ...(primary?.children || [])], brandOptions = [all('全部品牌'), ...directory.brands];
    this.directory = directory;
    const v1=this.data.filter1Values.filter(v=>options[0].includes(v)&&labels[0]===this.data.filter1Label),v2=this.data.filter2Values.filter(v=>options[1].includes(v)&&labels[1]===this.data.filter2Label);
    this.setData({ filter1Values:v1,filter2Values:v2,primaryId, categoryId, brandId, filter1, filter2, primaryOptions, secondaryOptions, brandOptions, currentCategory: current?.name || primary?.name || '全部材料', currentBrand: brandOptions.find(row => row.id === brandId)?.name || '', selectedFilters: [this.data.q && {key:'q',value:'',label:'搜索：'+this.data.q}, brandId && {key:'brandId',value:'',label:brandOptions.find(row=>row.id===brandId)?.name}, ...v1.map(v=>({key:'filter1Values',value:v,label:labels[0]+'：'+v})),...v2.map(v=>({key:'filter2Values',value:v,label:labels[1]+'：'+v}))].filter(Boolean),
      primaryIndex: Math.max(0, primaryOptions.findIndex(row => row.id === primaryId)), secondaryIndex: Math.max(0, secondaryOptions.findIndex(row => row.id === categoryId)), brandIndex: Math.max(0, brandOptions.findIndex(row => row.id === brandId)),
      filter1Label: labels[0], filter2Label: labels[1], filter1Options: options[0], filter2Options: options[1], filter1Index: filter1 ? options[0].slice(1).indexOf(filter1) + 1 : 0, filter2Index: filter2 ? options[1].slice(1).indexOf(filter2) + 1 : 0,
      filterHint: !exactChild ? '选择具体二级分类后，可使用对应行业属性筛选' : filter?.valuesTruncated ? '当前显示前100个属性候选值' : '' });
  },
  showError(e) { this.setData({ error: e.code === 'AMBIGUOUS_FILTER' ? '请选择具体规格后重试' : e.message || '材料加载失败', requestId: e.requestId || '' }); },
  choose(event, options) { const value = event.detail.value; if (!/^\d+$/.test(String(value))) return null; const index = Number(value); return Number.isSafeInteger(index) && index < options.length ? options[index] : null; },
  onPrimaryChange(event) { const row = this.choose(event, this.data.primaryOptions); if (!row) return; this.setData({ primaryId: row.id, categoryId: row.id, filter1: '', filter2: '',filter1Values:[],filter2Values:[] }); return this.reload(); },
  onSecondaryChange(event) { const row = this.choose(event, this.data.secondaryOptions); if (!row || !this.data.primaryId) return; this.setData({ categoryId: row.id || this.data.primaryId, filter1: '', filter2: '',filter1Values:[],filter2Values:[] }); return this.reload(); },
  onBrandChange(event) { const row = this.choose(event, this.data.brandOptions); if (!row || this.data.catalogBusy) return; this.setData({ brandId: row.id }); return this.reload(); },
  onFilterChange(event) { const slot = event.currentTarget.dataset.slot; if (!['1', '2'].includes(String(slot)) || this.data.catalogBusy) return; const key = 'filter' + slot; const value = this.choose(event, this.data[key + 'Options']); if (value === null) return; this.setData({ [key]: Number(event.detail.value) === 0 ? '' : value }); return this.reload(); },
  onKeywordInput(event) { this.setData({ keywordInput: event.detail.value }); },
  onSearch() { const q = this.data.keywordInput.trim(); if ([...q].length > 100) { this.setData({ error: '关键词最多100个字符' }); return; } this.setData({ q }); return this.reload(); },
  onClear() { this.setData({ q: '', keywordInput: '', primaryId: '', categoryId: '', brandId: '', filter1: '', filter2: '',filter1Values:[],filter2Values:[] }); return this.reload(); },
  onRailToggle() { this.setData({ railOpen: !this.data.railOpen }); },
  onCategoryTap(event) { const id = event.currentTarget.dataset.id; if (this.data.catalogBusy || !this.data.primaryOptions.some(row => row.id === id)) return; this.setData({ primaryId: id, categoryId: id, filter1: '', filter2: '',filter1Values:[],filter2Values:[], railOpen: false }); return this.reload(); },
  onBrandTap(event) { const id = event.currentTarget.dataset.id; if (this.data.catalogBusy || !this.data.brandOptions.some(row => row.id === id)) return; this.setData({ brandId: id }); return this.reload(); },
  onViewToggle() { this.setData({ listMode: !this.data.listMode }); },
  onFilterOpen() { this.draftSequence++;this.setData({draftSelected1:Object.fromEntries(this.data.filter1Values.map(v=>[v,true])),draftSelected2:Object.fromEntries(this.data.filter2Values.map(v=>[v,true]))}); overlayMotion.open(this,'filter',{draftFilter1Values:[...this.data.filter1Values],draftFilter2Values:[...this.data.filter2Values], filterOpen: true, draftBusy: false, draftError: '', draftFieldErrors:{category:'',filter1:'',filter2:''},specScrollTarget:'', draftCategoryId: this.data.categoryId, draftFilter1: this.data.filter1, draftFilter2: this.data.filter2, draftSecondaryIndex: this.data.secondaryIndex, draftFilter1Index: this.data.filter1Index, draftFilter2Index: this.data.filter2Index, draftFilter1Label: this.data.filter1Label, draftFilter2Label: this.data.filter2Label, draftFilter1Options: this.data.filter1Options, draftFilter2Options: this.data.filter2Options }); },
  onFilterClose() { this.draftSequence++; overlayMotion.close(this,'filter',{filterOpen:false,draftBusy:false},{draftFieldErrors:{category:'',filter1:'',filter2:''},specScrollTarget:''}); },
  onSheetTap() {},
  async onDraftSecondary(event) {
    const row = this.choose(event, this.data.secondaryOptions); if (!row) return;
    const seq = ++this.draftSequence, categoryId = row.id || this.data.primaryId;
    this.setData({ draftSelected1:{},draftSelected2:{},draftFilter1Values:[],draftFilter2Values:[],draftCategoryId: categoryId, draftSecondaryIndex: Number(event.detail.value), draftFilter1: '', draftFilter2: '', draftFilter1Index: 0, draftFilter2Index: 0, draftFilter1Label: '', draftFilter2Label: '', draftFilter1Options: ['不限'], draftFilter2Options: ['不限'], draftBusy: !!row.id, draftError: '',draftFieldErrors:{category:'',filter1:'',filter2:''},specScrollTarget:'' });
    if (!row.id) return;
    const current = () => this.visible && this.data.filterOpen && seq === this.draftSequence;
    try { const directory = await materials.catalog(categoryId); if (!current()) return; const f = directory.filters.find(item => item.categoryId === categoryId); this.setData({ draftFilter1Label: f?.filter1Label || '', draftFilter2Label: f?.filter2Label || '', draftFilter1Options: f?.filter1Label ? ['不限', ...f.filter1Values] : ['不限'], draftFilter2Options: f?.filter2Label ? ['不限', ...f.filter2Values] : ['不限'] }); }
    catch (_) { if (current()) this.setData({ 'draftFieldErrors.category': '规格暂未加载，请重新选择分类' }); }
    finally { if (current()) this.setData({ draftBusy: false }); }
  },
  onDraftFilter(event) { const slot = String(event.currentTarget.dataset.slot); if (!['1', '2'].includes(slot) || this.data.draftBusy) return; const value = this.choose(event, this.data['draftFilter' + slot + 'Options']); if (value === null) return; this.setData({ ['draftFilter' + slot]: Number(event.detail.value) ? value : '', ['draftFilter' + slot + 'Index']: Number(event.detail.value) }); },
  onDraftReset() { this.draftSequence++; this.setData({draftSelected1:{},draftSelected2:{},draftFilter1Values:[],draftFilter2Values:[], draftCategoryId: this.data.primaryId, draftSecondaryIndex: 0, draftFilter1: '', draftFilter2: '', draftFilter1Index: 0, draftFilter2Index: 0, draftFilter1Label: '', draftFilter2Label: '', draftFilter1Options: ['不限'], draftFilter2Options: ['不限'], draftBusy: false, draftError: '',draftFieldErrors:{category:'',filter1:'',filter2:''},specScrollTarget:'' }); },
  onSort(){this.setData({sort:this.data.sort==='latest'?'default':'latest'});return this.reload();},
  onRemoveFilter(e){const {key,value}=e.currentTarget.dataset;if(['filter1Values','filter2Values'].includes(key))this.setData({[key]:this.data[key].filter(v=>v!==value)});else if(key==='q')this.setData({q:'',keywordInput:''});else if(key==='brandId')this.setData({brandId:''});else return;return this.reload();},
  onDraftToggle(e){const {slot,value}=e.currentTarget.dataset;if(!['1','2'].includes(String(slot))||this.data.draftBusy)return;const options=this.data['draftFilter'+slot+'Options'];if(!options.slice(1).includes(value))return;const key='draftFilter'+slot+'Values',set=new Set(this.data[key]);set.has(value)?set.delete(value):set.add(value);if(set.size>10){this.setData({['draftFieldErrors.filter'+slot]:'每项规格最多选择10个条件'});this.locateSpecField('filter'+slot);return;}this.setData({[key]:[...set],['draftSelected'+slot]:Object.fromEntries([...set].map(v=>[v,true])),['draftFieldErrors.filter'+slot]:'',draftError:''});},
  locateSpecField(field){this.setData({specScrollTarget:''},()=>wx.nextTick(()=>{if(this.viewReady&&this.data.filterOpen)this.setData({specScrollTarget:'spec-field-'+field});}));},
  onFilterApply() { if (!this.data.filterOpen || this.data.filterClosing || this.data.draftBusy || this.data.draftError) return; const first=Object.keys(this.data.draftFieldErrors).find(k=>this.data.draftFieldErrors[k]);if(first){this.locateSpecField(first);return;} this.onFilterClose(); this.setData({filter1Values:this.data.draftFilter1Values,filter2Values:this.data.draftFilter2Values, categoryId: this.data.draftCategoryId, filter1: this.data.draftFilter1, filter2: this.data.draftFilter2, filter1Label: this.data.draftFilter1Label, filter2Label: this.data.draftFilter2Label, filterOpen: false }); return this.reload(); },
  onPullDownRefresh() { return this.reload(); }, onReachBottom() { return this.loadMore(); },

  onOpenMaterial(event) { if(this.data.staleResults || this.data.loading)return; const id = event.currentTarget.dataset.id; try { materials.checkId(id); this.emitDetail('materials', id, (this.data.items.find(row => row.id === id) || {}).title || ''); } catch (_) {} },
  onCoverError(event) { if (!this.visible) return; const id = event.currentTarget.dataset.id, index = this.data.items.findIndex(row => row.id === id); if (index >= 0) this.setData({ ['items[' + index + '].coverFailed']: true }); }
};

Object.assign(definition, require('../../../utils/catalog-list').catalogList({
  prepare() {
    if (!this.initialCategoryId) return;
    this.setData({ primaryId: this.initialCategoryId, categoryId: this.initialCategoryId, brandId: '', filter1: '', filter2: '', filter1Values: [], filter2Values: [] });
    this.initialCategoryId = '';
  },
  async catalog(snapshot, scope, current) {
    let directory;
    try { directory = await materials.catalog(snapshot.categoryId, scope); }
    catch(e) { if(e.code !== 'INVALID_CATEGORY' || !current()) throw e; Object.assign(snapshot,{primaryId:'',categoryId:'',brandId:'',filter1Values:[],filter2Values:[]}); directory=await materials.catalog('',scope); }
    const category = materials.findCategory(directory, snapshot.categoryId);
    if(category)snapshot.primaryId = category.parentId || category.id;
    const patch = {};
    const shadow = { data: snapshot, setData(value) { Object.assign(patch, value); } };
    definition.applyCatalog.call(shadow, directory);
    return { directory, patch };
  },
  list: (query, scope) => materials.list(query, scope), card: (row, directory) => materials.card(row, directory)
}));
Component(createMainView('materials', definition));
