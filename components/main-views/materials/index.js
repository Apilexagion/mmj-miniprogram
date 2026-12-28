const { createMainView } = require('../../../utils/main-view');
const materials = require('../../../services/materials');
const overlayMotion = require('../../../utils/overlay-motion');
const { updateMainLayout } = require('../../../utils/main-layout');
const { viewport } = require('../../../utils/viewport');
const cardFavorites = require('../../../utils/card-favorites');
const all = name => ({ id: '', name });
const COVER_RETRY_DELAY = 1000;
const COVER_RETRY_LIMIT = 5;
const COVER_RETRY_MAX_ACTIVE = 2;
const COVER_RETRY_JITTER = 120;

function toMap(values) { return Object.fromEntries((values || []).map(value => [value, true])); }
function withSelectionMaps(patch, current) {
  const brands = patch.brandIds !== undefined ? patch.brandIds : current.brandIds;
  const specs = patch.filter1Values !== undefined ? patch.filter1Values : current.filter1Values;
  const materials = patch.filter2Values !== undefined ? patch.filter2Values : current.filter2Values;
  const series = patch.filter3Values !== undefined ? patch.filter3Values : current.filter3Values;
  return { ...patch, selectedBrands: toMap(brands), selectedSpecs: toMap(specs), selectedMaterials: toMap(materials), selectedSeries: toMap(series) };
}
function activeCount(data) { return (data.q ? 1 : 0) + (data.categoryId && data.categoryId !== data.primaryId ? 1 : 0) + (data.brandIds || []).length + (data.filter1Values || []).length + (data.filter2Values || []).length + (data.filter3Values || []).length; }
function groupSpecs(values, counts = {}) {
  const groups = [
    { label: '全部规格', values: [] }, { label: '大规格', values: [] }, { label: '主流中大', values: [] },
    { label: '常规规格', values: [] }, { label: '小规格 / 长条', values: [] }, { label: '其他规格', values: [] },
  ];
  for (const raw of values || []) {
    const value = String(raw);
    if (value === '不限') { groups[0].values.push(value); continue; }
    const nums = (value.match(/\d+/g) || []).map(Number);
    const max = nums.length ? Math.max(...nums) : 0;
    let index = 5;
    if (/[×xX]/.test(value) && nums.length >= 2) index = max >= 1200 ? 1 : max >= 750 ? 2 : max >= 600 ? 3 : 4;
    else if (/长条|条形/.test(value)) index = 4;
    groups[index].values.push(value);
  }
  return groups.filter(group => group.values.length).map(group => ({ label: group.label, items: group.values.map(value => ({ value, count: Number(counts[value]) || 0 })) }));
}
function flatOptions(values, counts = {}) { return (values || []).map(value => ({ value, count: Number(counts[value]) || 0 })); }
function scopedFilter(directory, categoryId, primaryId) {
  return directory.filters.find(row => row.categoryId === categoryId) || directory.filters.find(row => row.categoryId === primaryId) || {};
}
function draftOptions(directory, primaryId, categoryId) {
  const primary = directory.categories.find(row => row.id === primaryId) || null;
  const filter = scopedFilter(directory, categoryId, primaryId);
  return {
    draftSecondaryOptions: [all('全部品类'), ...(primary?.children || [])],
    draftBrandOptions: directory.brands,
    draftSpecGroups: groupSpecs(filter.filter1Values, filter.filter1Counts),
    draftMaterialGroups: groupSpecs(filter.filter2Values, filter.filter2Counts),
    draftSeriesOptions: flatOptions(filter.filter3Values, filter.filter3Counts),
    draftFilter1Label: filter.filter1Label || '规格/尺寸', draftFilter2Label: filter.filter2Label || '材质/类型', draftFilter3Label: filter.filter3Label || '系列',
    draftHint: filter.filter1Values?.length ? '' : '当前分类未配置规格筛选',
    draftSeriesHint: filter.filter3Values?.length ? '' : '当前分类未配置系列筛选',
  };
}

const definition = {
  data: {
    ...cardFavorites.initial,
    mainTop: 88, safeBottom: 0, railOpen: true, railExpandedId: '', railScrollTop: 0, flowReflow: false,
    filterOpen: false, filterMounted: false, filterClosing: false, draftBusy: false, draftError: '',
    draftPrimaryId: '', draftCategoryId: '', draftBrandIds: [], draftSelectedBrands: {},
    draftFilter1Values: [], draftFilter2Values: [], draftFilter3Values: [], draftFilter3Values: [], draftSelected1: {}, draftSelected2: {}, draftSelected3: {}, draftSelected3: {},
    draftSecondaryOptions: [all('全部品类')], draftBrandOptions: [], draftSpecGroups: [], draftMaterialGroups: [], draftSeriesOptions: [],
    draftFilter1Label: '规格/尺寸', draftFilter2Label: '材质/类型', draftFilter3Label: '系列', draftHint: '', draftSeriesHint: '',
    primaryId: '', categoryId: '', brandIds: [], filter1Values: [], filter2Values: [], filter3Values: [], filter3Values: [],
    selectedBrands: {}, selectedSpecs: {}, selectedMaterials: {}, selectedSeries: {},
    primaryOptions: [all('全部分类')], secondaryOptions: [all('全部品类')], brandOptions: [],
    specGroups: [], materialGroups: [], seriesOptions: [], filter1Label: '规格/尺寸', filter2Label: '材质/类型', filter3Label: '系列', filterHint: '', seriesHint: '',
    selectedFilters: [], appliedFilterCount: 0, currentPrimary: '全部材料', currentCategory: '全部材料',
    q: '', keywordInput: '', sort: 'default',
    items: [], page: 0, total: 0, hasMore: false, loading: false, loadingMore: false, catalogBusy: false, error: '', requestId: '',
    staleResults: false, flowHeight: 0, showBackTop: false, backTopAnimating: false,
  },
  ...cardFavorites.methods,
  pulseFlow() {
    clearTimeout(this.flowPulseTimer);
    this.setData({ flowReflow: true });
    this.flowPulseTimer = setTimeout(() => this.setData({ flowReflow: false }), 340);
  },
  clearCoverRetries() {
    for (const timer of (this.coverRetries || new Map()).values()) clearTimeout(timer);
    this.coverRetries?.clear();
    this.coverRetryQueue = [];
    this.coverRetryActive = new Set();
  },
  cancelCoverRetry(id) {
    clearTimeout(this.coverRetries?.get(id));
    this.coverRetries?.delete(id);
    this.coverRetryQueue = (this.coverRetryQueue || []).filter(job => job.id !== id);
    this.coverRetryActive?.delete(id);
  },
  drainCoverRetryQueue() {
    if (!this.visible || this.data.staleResults) return;
    if (!this.coverRetryQueue) this.coverRetryQueue = [];
    if (!this.coverRetryActive) this.coverRetryActive = new Set();
    while (this.coverRetryActive.size < COVER_RETRY_MAX_ACTIVE && this.coverRetryQueue.length) {
      const job = this.coverRetryQueue.shift();
      const i = this.data.items.findIndex(item => item.id === job.id && item.coverUrl === job.url);
      const current = this.data.items[i];
      if (i < 0 || !current.coverFailed || (current.coverAttempt || 0) !== job.attempt || this.coverRetryActive.has(job.id)) continue;
      this.coverRetryActive.add(job.id);
      this.setData({
        ['items[' + i + '].coverFailed']: false,
        ['items[' + i + '].coverRetrying']: true,
        ['items[' + i + '].coverAttempt']: job.attempt + 1,
      });
    }
  },
  releaseCoverRetry(id, attempt) {
    const current = (this.data.items || []).find(row => row.id === id);
    if (!current || (attempt !== undefined && Number(attempt) !== (current.coverAttempt || 0))) return;
    if (this.coverRetryActive?.delete(id)) this.drainCoverRetryQueue();
  },
  resetFailedCovers() {
    this.clearCoverRetries();
    this.flow?.clearCoverState?.();
    const patch = {};
    (this.data.items || []).forEach((row, i) => {
      if (!row.coverFailed && !row.coverAttempt && !row.coverRetrying) return;
      patch['items[' + i + '].coverFailed'] = false;
      patch['items[' + i + '].coverAttempt'] = 0;
      patch['items[' + i + '].coverRetrying'] = false;
    });
    if (Object.keys(patch).length) this.setData(patch);
  },
  scheduleCoverRetry(index, row, url) {
    if (!this.coverRetries) this.coverRetries = new Map();
    if (!this.coverRetryQueue) this.coverRetryQueue = [];
    const key = row.id, attempt = row.coverAttempt || 0;
    clearTimeout(this.coverRetries.get(key));
    this.coverRetryQueue = this.coverRetryQueue.filter(job => job.id !== key);
    // 1秒基准 + 位置/次数错峰，避免整屏失败卡片在同一时刻一起重试。
    const delay = COVER_RETRY_DELAY + (index % 8) * COVER_RETRY_JITTER + (attempt % 3) * 40;
    const timer = setTimeout(() => {
      if (this.coverRetries?.get(key) !== timer) return;
      this.coverRetries.delete(key);
      if (!this.visible || this.data.staleResults) return;
      const i = this.data.items.findIndex(item => item.id === key && item.coverUrl === url);
      const current = this.data.items[i];
      if (i < 0 || !current.coverFailed || (current.coverAttempt || 0) !== attempt) return;
      this.coverRetryQueue.push({ id: key, url, attempt });
      this.drainCoverRetryQueue();
    }, delay);
    this.coverRetries.set(key, timer);
  },
  resetRailScroll() {
    if (this.data.railScrollTop !== 0) { this.setData({ railScrollTop: 0 }); return; }
    this.setData({ railScrollTop: 1 }, () => wx.nextTick(() => this.setData({ railScrollTop: 0 })));
  },
  onLoad(options = {}) {
    this.sequence = 0; this.draftSequence = 0; this.directory = null; this.draftDirectory = null; this.coverRetries = new Map();
    this.pendingPage = null; updateMainLayout(this); this.initCardFavorites('materials');
    this.initialCategoryId = '';
    if (options.categoryId) { try { this.initialCategoryId = materials.checkId(options.categoryId); } catch (_) {} }
  },
  onShow() { this.resetFailedCovers(); return this.resumeList(); },
  onHide() { this.stopBackTopScroll(); this.clearCoverRetries(); this.visible = false; this.cancelListRead(); this.sequence = (this.sequence || 0) + 1; this.draftSequence = (this.draftSequence || 0) + 1; this.pendingPage = null; this.hideCardFavorites(); this.setData({ ...overlayMotion.reset(this, ['filter']), filterOpen: false, draftBusy: false, draftError: '' }); },
  onUnload() { overlayMotion.reset(this, ['filter']); this.stopBackTopScroll(); this.clearCoverRetries(); this.visible = false; this.cancelListRead(); clearTimeout(this.flowPulseTimer); this.sequence = (this.sequence || 0) + 1; this.draftSequence = (this.draftSequence || 0) + 1; this.pendingPage = null; this.destroyCardFavorites(); },
  onResize() { updateMainLayout(this); this.resizeFlow(); },
  query(page, data = this.data) {
    const query = { page, sort: data.sort };
    if (data.q) query.q = data.q;
    if (data.categoryId || data.primaryId) query.categoryId = data.categoryId || data.primaryId;
    if (data.brandIds?.length) query.brandIds = data.brandIds;
    if (data.filter1Values?.length) query.filter1Values = data.filter1Values;
    if (data.filter2Values?.length) query.filter2Values = data.filter2Values;
    if (data.filter3Values?.length) query.filter3Values = data.filter3Values;
    return query;
  },
  applyCatalog(directory) {
    let { primaryId, categoryId } = this.data;
    if (this.initialCategoryId) {
      const initial = materials.findCategory(directory, this.initialCategoryId);
      if (initial) { primaryId = initial.parentId || initial.id; categoryId = initial.id; this.data.railExpandedId = primaryId; }
      this.initialCategoryId = '';
    }
    const primary = directory.categories.find(row => row.id === primaryId) || null;
    if (!primary) { primaryId = ''; categoryId = ''; }
    else if (categoryId !== primaryId && !primary.children.some(row => row.id === categoryId)) categoryId = primaryId;
    const current = materials.findCategory(directory, categoryId) || primary;
    const filter = scopedFilter(directory, categoryId, primaryId);
    const brandOptions = directory.brands;
    const validBrands = this.data.brandIds.filter(id => brandOptions.some(row => row.id === id));
    const valid1 = this.data.filter1Values.filter(value => filter.filter1Values?.includes(value));
    const valid2 = this.data.filter2Values.filter(value => filter.filter2Values?.includes(value));
    const valid3 = this.data.filter3Values.filter(value => filter.filter3Values?.includes(value));
    const primaryOptions = [{ ...all('全部分类'), count: directory.categories.reduce((n, row) => n + row.count, 0) }, ...directory.categories];
    const secondaryOptions = [all('全部品类'), ...(primary?.children || [])];
    let railExpandedId = this.data.railExpandedId;
    if (railExpandedId && !primaryOptions.some(row => row.id === railExpandedId)) railExpandedId = '';
    const selectedFilters = [
      this.data.q && { key: 'q', value: '', label: '搜索：' + this.data.q },
      current && categoryId && { key: 'categoryId', value: current.id, label: '分类：' + current.name },
      ...validBrands.map(id => ({ key: 'brandId', value: id, label: '品牌：' + (brandOptions.find(row => row.id === id)?.name || id) })),
      ...valid1.map(value => ({ key: 'filter1Values', value, label: (filter.filter1Label || '规格') + '：' + value })),
      ...valid2.map(value => ({ key: 'filter2Values', value, label: (filter.filter2Label || '材质') + '：' + value })),
      ...valid3.map(value => ({ key: 'filter3Values', value, label: (filter.filter3Label || '系列') + '：' + value })),
    ].filter(Boolean);
    this.directory = directory;
    const patch = withSelectionMaps({
      primaryId, categoryId, railExpandedId, brandIds: validBrands, filter1Values: valid1, filter2Values: valid2, filter3Values: valid3,
      primaryOptions, secondaryOptions, brandOptions,
      specGroups: groupSpecs(filter.filter1Values, filter.filter1Counts), materialGroups: groupSpecs(filter.filter2Values, filter.filter2Counts), seriesOptions: flatOptions(filter.filter3Values, filter.filter3Counts),
      filter1Label: filter.filter1Label || '规格/尺寸', filter2Label: filter.filter2Label || '材质/类型', filter3Label: filter.filter3Label || '系列',
      filterHint: filter.filter1Values?.length ? '' : '当前分类未配置规格筛选', seriesHint: filter.filter3Values?.length ? '' : '当前分类未配置系列筛选',
      selectedFilters, currentPrimary: primary?.name || '全部材料', currentCategory: current?.name || '全部材料',
    }, { brandIds: validBrands, filter1Values: valid1, filter2Values: valid2, filter3Values: valid3 });
    patch.appliedFilterCount = activeCount({ ...this.data, ...patch });
    this.setData(patch);
  },
  showError(e) { this.setData({ error: e.code === 'AMBIGUOUS_FILTER' ? '请选择具体规格后重试' : e.message || '材料加载失败', requestId: e.requestId || '' }); },
  onSearch() { const q = this.data.keywordInput.trim(); if ([...q].length > 100) { this.setData({ error: '关键词最多100个字符' }); return; } this.setData({ q }); return this.reload(); },
  onKeywordInput(event) { this.setData({ keywordInput: event.detail.value }); },
  onSort() { this.setData({ sort: this.data.sort === 'latest' ? 'default' : 'latest' }); return this.reload(); },
  onClear() { this.pulseFlow(); this.setData(withSelectionMaps({ q: '', keywordInput: '', primaryId: '', categoryId: '', railExpandedId: '', brandIds: [], filter1Values: [], filter2Values: [], filter3Values: [] }, this.data)); return this.reload(); },
  onRailToggle() { const opening = !this.data.railOpen; this.pulseFlow(); this.setData({ railOpen: opening }, () => { if (opening) this.resetRailScroll(); this.resizeFlow(); }); },
  onPrimaryTap(event) {
    const id = event.currentTarget.dataset.id;
    if (!this.data.primaryOptions.some(row => row.id === id)) return;
    if (id && this.data.primaryId === id) {
      const expanded = this.data.railExpandedId === id ? '' : id;
      this.setData({ railExpandedId: expanded }, () => { if (expanded) this.resetRailScroll(); });
      return;
    }
    this.pulseFlow();
    this.setData(withSelectionMaps({ primaryId: id, categoryId: id, railExpandedId: id || '', brandIds: [], filter1Values: [], filter2Values: [], filter3Values: [] }, this.data), () => { this.resetRailScroll(); this.resizeFlow(); });
    return this.reload();
  },
  onCategoryTap(event) { return this.onPrimaryTap(event); },
  onSecondaryTap(event) { const id = event.currentTarget.dataset.id; if (!this.data.secondaryOptions.some(row => row.id === id)) return; this.pulseFlow(); this.setData(withSelectionMaps({ categoryId: id || this.data.primaryId, railExpandedId: this.data.primaryId || '', brandIds: [], filter1Values: [], filter2Values: [], filter3Values: [] }, this.data)); return this.reload(); },
  onBrandTap(event) { const id = event.currentTarget.dataset.id; if (id === '') { if (!this.data.brandIds.length) return; this.pulseFlow(); this.setData(withSelectionMaps({ brandIds: [] }, this.data)); return this.reload(); } if (!id || !this.data.brandOptions.some(row => row.id === id)) return; const brandIds = this.data.brandIds.includes(id) ? this.data.brandIds.filter(v => v !== id) : [...this.data.brandIds, id]; this.pulseFlow(); this.setData(withSelectionMaps({ brandIds }, this.data)); return this.reload(); },
  onRailSpecTap(event) { const value = event.currentTarget.dataset.value; if (value === undefined) return; const filter1Values = value === '不限' ? [] : this.data.filter1Values.includes(value) ? [] : [value]; this.pulseFlow(); this.setData(withSelectionMaps({ filter1Values, filter2Values: [], filter3Values: [], railOpen: filter1Values.length ? false : this.data.railOpen }, this.data), () => this.resizeFlow()); return this.reload(); },
  onSeriesTap(event) { const value = event.currentTarget.dataset.value; if (value === undefined || !this.data.seriesOptions.some(row => row.value === value)) return; const filter3Values = this.data.filter3Values.includes(value) ? [] : [value]; this.pulseFlow(); this.setData(withSelectionMaps({ filter3Values }, this.data)); return this.reload(); },
  onRemoveFilter(event) {
    const { key, value } = event.currentTarget.dataset;
    let patch = null;
    if (key === 'q') patch = { q: '', keywordInput: '' };
    else if (key === 'categoryId') patch = { categoryId: this.data.primaryId };
    else if (key === 'brandId') patch = { brandIds: this.data.brandIds.filter(v => v !== value) };
    else if (key === 'filter1Values') patch = { filter1Values: this.data.filter1Values.filter(v => v !== value) };
    else if (key === 'filter2Values') patch = { filter2Values: this.data.filter2Values.filter(v => v !== value) };
    else if (key === 'filter3Values') patch = { filter3Values: this.data.filter3Values.filter(v => v !== value) };
    if (!patch) return;
    this.pulseFlow();
    this.setData(withSelectionMaps(patch, this.data));
    return this.reload();
  },
  onFilterOpen() {
    this.draftSequence = (this.draftSequence || 0) + 1; this.draftDirectory = this.directory;
    const data = this.data;
    overlayMotion.open(this, 'filter', {
      filterOpen: true, draftBusy: false, draftError: '', draftPrimaryId: data.primaryId, draftCategoryId: data.categoryId || data.primaryId,
      draftBrandIds: [...data.brandIds], draftSelectedBrands: toMap(data.brandIds), draftFilter1Values: [...data.filter1Values], draftFilter2Values: [...data.filter2Values], draftFilter3Values: [...data.filter3Values],
      draftSelected1: toMap(data.filter1Values), draftSelected2: toMap(data.filter2Values), draftSelected3: toMap(data.filter3Values),
      ...draftOptions(this.directory || { categories: [], brands: [], filters: [] }, data.primaryId, data.categoryId || data.primaryId),
    });
  },
  onFilterClose() { this.draftSequence = (this.draftSequence || 0) + 1; overlayMotion.close(this, 'filter', { filterOpen: false, draftBusy: false }, { draftError: '' }); },
  async loadDraftCatalog(categoryId) {
    const seq = this.draftSequence = (this.draftSequence || 0) + 1;
    this.setData({ draftBusy: true, draftError: '' });
    try {
      const directory = await materials.catalog(categoryId);
      if (!this.visible || !this.data.filterOpen || seq !== this.draftSequence) return;
      this.draftDirectory = directory;
      this.setData(draftOptions(directory, this.data.draftPrimaryId, this.data.draftCategoryId));
    } catch (e) { if (this.visible && this.data.filterOpen && seq === this.draftSequence) this.setData({ draftError: e.message || '分类加载失败' }); }
    finally { if (this.visible && this.data.filterOpen && seq === this.draftSequence) this.setData({ draftBusy: false }); }
  },
  onDraftPrimary(event) { const id = event.currentTarget.dataset.id; if (!this.data.primaryOptions.some(row => row.id === id)) return; this.setData({ draftPrimaryId: id, draftCategoryId: id, draftBrandIds: [], draftSelectedBrands: {}, draftFilter1Values: [], draftFilter2Values: [], draftFilter3Values: [], draftSelected1: {}, draftSelected2: {}, draftSelected3: {} }); return this.loadDraftCatalog(id); },
  onDraftSecondary(event) { const id = event.currentTarget.dataset.id; if (!this.data.draftSecondaryOptions.some(row => row.id === id)) return; const categoryId = id || this.data.draftPrimaryId; this.setData({ draftCategoryId: categoryId, draftBrandIds: [], draftSelectedBrands: {}, draftFilter1Values: [], draftFilter2Values: [], draftFilter3Values: [], draftSelected1: {}, draftSelected2: {}, draftSelected3: {} }); return this.loadDraftCatalog(categoryId); },
  onDraftToggle(event) {
    const { slot, value } = event.currentTarget.dataset;
    if (!['1', '2', '3'].includes(String(slot))) return;
    const key = 'draftFilter' + slot + 'Values', selectedKey = 'draftSelected' + slot;
    const set = new Set(this.data[key]);
    if (set.has(value)) set.delete(value); else { if (set.size >= 10) { this.setData({ draftError: '每项筛选最多选择10个条件' }); return; } set.add(value); }
    this.setData({ [key]: [...set], [selectedKey]: toMap([...set]), draftError: '' });
  },
  onDraftBrand(event) {
    const id = event.currentTarget.dataset.id;
    if (id === '') { this.setData({ draftBrandIds: [], draftSelectedBrands: {}, draftError: '' }); return; }
    if (!id) return;
    const set = new Set(this.data.draftBrandIds);
    if (set.has(id)) set.delete(id); else { if (set.size >= 10) { this.setData({ draftError: '品牌最多选择10个' }); return; } set.add(id); }
    this.setData({ draftBrandIds: [...set], draftSelectedBrands: toMap([...set]), draftError: '' });
  },
  onDraftClear() { const id = this.data.draftCategoryId || this.data.draftPrimaryId; this.setData({ draftBrandIds: [], draftSelectedBrands: {}, draftFilter1Values: [], draftFilter2Values: [], draftFilter3Values: [], draftSelected1: {}, draftSelected2: {}, draftSelected3: {}, draftError: '' }); return this.loadDraftCatalog(id); },
  onSheetTap() {},
  onFilterApply() {
    if (!this.data.filterOpen || this.data.filterClosing || this.data.draftBusy) return;
    this.pulseFlow();
    this.draftSequence = (this.draftSequence || 0) + 1;
    const patch = withSelectionMaps({
      categoryId: this.data.draftCategoryId || this.data.draftPrimaryId,
      brandIds: [...this.data.draftBrandIds], filter1Values: [...this.data.draftFilter1Values], filter2Values: [...this.data.draftFilter2Values], filter3Values: [...this.data.draftFilter3Values],
      railOpen: this.data.draftFilter1Values.length ? false : this.data.railOpen,
    }, this.data);
    overlayMotion.close(this, 'filter', { ...patch, filterOpen: false }, { draftError: '' });
    this.resizeFlow();
    return this.reload();
  },
  onRefreshCover(event) {
    if (!this.visible) return;
    const id = event.currentTarget.dataset.id;
    const index = this.data.items.findIndex(row => row.id === id);
    if (index < 0) return;
    const row = this.data.items[index];
    if (!row.coverUrl) return;
    this.cancelCoverRetry(id);
    this.setData({
      ['items[' + index + '].coverFailed']: false,
      ['items[' + index + '].coverAttempt']: 0,
      ['items[' + index + '].coverRetrying']: true,
    });
  },
  stopBackTopScroll() { clearTimeout(this.backTopTimer); this.backTopTimer = null; },
  async onBackToTop() {
    this.stopBackTopScroll();
    const start = Math.max(0, Number(this.viewScrollTop) || 0);
    if (start <= 0) { this.viewScrollTop = 0; this.setData({ showBackTop: false, retainedScrollTop: 0 }); this.renderFlow?.(true, 0); return; }
    this.setData({ showBackTop: false, backTopAnimating: true, retainedScrollTop: start });
    // 深滚动后首页可能已被缓存淘汰；先静默恢复，避免动画途中出现空列表。
    try { await this.renderFlow?.(true, 0); } catch (_) {}
    if (!this.visible) { this.stopBackTopScroll(); this.setData({ backTopAnimating: false }); return; }
    const duration = Math.min(520, Math.max(240, start * .16));
    const steps = Math.max(6, Math.ceil(duration / 32));
    let step = 0;
    const tick = () => {
      if (!this.visible) { this.stopBackTopScroll(); this.setData({ backTopAnimating: false }); return; }
      step += 1;
      const progress = Math.min(1, step / steps);
      const eased = 1 - Math.pow(1 - progress, 3);
      const top = Math.round(start * (1 - eased));
      this.viewScrollTop = top;
      this.flowTop = Math.max(0, top - (this.flowOrigin || 0));
      this.setData({ retainedScrollTop: top });
      this.renderFlow?.();
      if (progress < 1) { this.backTopTimer = setTimeout(tick, 32); return; }
      this.stopBackTopScroll();
      this.setData({ retainedScrollTop: 0, backTopAnimating: false, showBackTop: false });
      this.renderFlow?.();
    };
    this.backTopTimer = setTimeout(tick, 16);
  },
  onOpenMaterial(event) {
    if (this.data.staleResults || this.data.loading) return;
    const id = event.currentTarget.dataset.id;
    const row = this.data.items.find(item => item.id === id);
    if (row?.coverUrl && row.coverFailed) { this.onRefreshCover(event); return; }
    try { materials.checkId(id); this.emitDetail('materials', id, row?.title || ''); } catch (_) {}
  },
  onCoverError(event) {
    if (!this.visible) return;
    const id = event.currentTarget.dataset.id, url = event.currentTarget.dataset.url, attempt = event.currentTarget.dataset.attempt;
    const index = this.data.items.findIndex(row => row.id === id && (!url || row.coverUrl === url));
    if (index < 0) return;
    const row = this.data.items[index];
    if (!row.coverUrl || row.coverFailed) return;
    // 忽略上一轮图片事件，避免旧失败把新重试又打回等待态。
    if (attempt !== undefined && Number(attempt) !== (row.coverAttempt || 0)) return;
    this.releaseCoverRetry(id, attempt);
    // 冷启动并发请求 size=screen 可能触发 PREVIEW_BUSY(429)，先用详情页同款原图兜底。
    if (row.coverUrl.endsWith('&size=screen')) {
      this.setData({
        ['items[' + index + '].coverUrl']: row.coverUrl.replace(/&size=screen$/, ''),
        ['items[' + index + '].coverAttempt']: 0,
        ['items[' + index + '].coverFailed']: false,
        ['items[' + index + '].coverRetrying']: true,
      });
      return;
    }
    // 原图也可能撞衍生图并发上限；错峰重试最多5次，同时只放行2张，避免重试风暴。
    if ((row.coverAttempt || 0) < COVER_RETRY_LIMIT) {
      this.setData({ ['items[' + index + '].coverFailed']: true, ['items[' + index + '].coverRetrying']: true });
      this.scheduleCoverRetry(index, row, row.coverUrl);
      return;
    }
    this.cancelCoverRetry(id);
    this.setData({ ['items[' + index + '].coverFailed']: true, ['items[' + index + '].coverRetrying']: false });
  },
  onCoverLoad(event) {
    if (!this.visible || !this.flow || this.data.staleResults) return;
    const id = event.currentTarget.dataset.id, url = event.currentTarget.dataset.url, attempt = event.currentTarget.dataset.attempt;
    this.releaseCoverRetry(id, attempt);
    const index = this.data.items.findIndex(row => row.id === id && (!url || row.coverUrl === url));
    const patch = {};
    if (index >= 0 && this.data.items[index].coverRetrying) patch['items[' + index + '].coverRetrying'] = false;
    if (id && this.coverRetries?.has(id)) { clearTimeout(this.coverRetries.get(id)); this.coverRetries.delete(id); }
    const width = Number(event.detail?.width), height = Number(event.detail?.height);
    if (!id || !width || !height) { if (Object.keys(patch).length) this.setData(patch); return; }
    const aspect = Math.max(.65, Math.min(1.85, height / width));
    if (this.flow.setAspect(id, aspect)) { patch.flowHeight = this.flow.height; if (Object.keys(patch).length) this.setData(patch); this.publishFlow(); return; }
    if (Object.keys(patch).length) this.setData(patch);
  },
};

Object.assign(definition, require('../../../utils/catalog-list').catalogList({
  prepare() { if (!this.initialCategoryId) return; this.setData({ primaryId: this.initialCategoryId, categoryId: this.initialCategoryId, brandIds: [], filter1Values: [], filter2Values: [], filter3Values: [] }); this.initialCategoryId = ''; },
  async catalog(snapshot, scope, current) {
    let directory;
    try { directory = await materials.catalog(snapshot.categoryId || '', scope); }
    catch (e) { if (e.code !== 'INVALID_CATEGORY' || !current()) throw e; Object.assign(snapshot, { primaryId: '', categoryId: '', brandIds: [], filter1Values: [], filter2Values: [], filter3Values: [] }); directory = await materials.catalog('', scope); }
    const category = materials.findCategory(directory, snapshot.categoryId);
    if (category) snapshot.primaryId = category.parentId || category.id;
    const patch = {};
    const shadow = { data: snapshot, setData(value) { Object.assign(patch, value); } };
    definition.applyCatalog.call(shadow, directory);
    return { directory, patch };
  },
  columns: 2,
  persistCache: true,
  cacheScope: 'materials',
  flowWidth() { const v = viewport(); const rail = this.data.railOpen ? (v.width >= 700 ? 222 : 168) : 0; return Math.max(160, v.contentWidth - 28 - rail); },
  list: (query, scope) => materials.list(query, scope), card: (row, directory) => materials.card(row, directory),
}));
const catalogScroll = definition.onPageScroll;
definition.onPageScroll = function(event) {
  if (catalogScroll) catalogScroll.call(this, event);
  if (!this.data.backTopAnimating) this.setData({ showBackTop: (event?.scrollTop || 0) > 300 });
};
Component(createMainView('materials', definition));
