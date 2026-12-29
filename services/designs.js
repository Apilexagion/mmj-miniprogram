const { request } = require('../utils/request');
const { validId } = require('../utils/session');
const { gallery, toScreenUrl } = require('../utils/content-media');
const { mediaUrl } = require('../config/public');
const { designerName } = require('../utils/designer-name');
const PAGE_SIZE = 20;
const invalid = () => new Error('内容数据或查询参数无效');
function typeName(type) { if (!['plans', 'cases'].includes(type)) throw invalid(); return type; }
function checkId(id) { if (!validId(id)) throw invalid(); return id; }
function tag(row, kind) { if (!row || !validId(row.id) || !['label', 'scene', 'style', 'area'].includes(row.kind) || (kind && row.kind !== kind) || typeof row.name !== 'string') throw invalid(); return { id: row.id, kind: row.kind, name: row.name }; }
async function catalog(type, scope) {
  const data = (await request('/catalog', { query: { scope: typeName(type) }, scope })).data;
  if (!data || !['tags', 'scenes', 'styles', 'areas'].every(key => Array.isArray(data[key]))) throw invalid();
  return { tags: data.tags.map(row => tag(row, 'label')), scenes: data.scenes.map(row => tag(row, 'scene')), styles: data.styles.map(row => tag(row, 'style')), areas: data.areas.map(row => tag(row, 'area')) };
}
function content(row, type, detail = false) {
  if (!row || !validId(row.id) || row.type !== type || row.state !== 'normal' || typeof row.title !== 'string' || !Array.isArray(row.tags)) throw invalid();
  // 支持旧版目录与新版公开详情，未识别的响应不展示媒体。
  const recognized=type!=='plans'||['public','full','public-full'].includes(row.accessMode);
  const value = { id: row.id, type, title: row.title, description: recognized&&typeof row.description === 'string' ? row.description : '', tags: row.tags.map(row => tag(row)), media:recognized?row.media:[], cover:recognized?row.cover:null, version: row.version };
  const display = gallery(value, type);
  const plain = key => row[key] === null || row[key] === undefined || typeof row[key] === 'string' ? (row[key] || '') : invalid();
  const result = { id: value.id, type, title: value.title, description: value.description, designerName: type === 'plans' ? designerName(row.designerName) : '', area: type === 'plans' ? plain('area') : '', address: type === 'plans' ? plain('address') : '', tags: value.tags, version: value.version, accessMode:row.accessMode||'public', ...display, coverUrl: display.images[0]?.previewUrl || display.images[0]?.url || '' };
  if (detail && type === 'plans') {
    if (!Array.isArray(row.materials)) throw invalid();
    const seen = new Set();
    result.materials = row.materials.map(link => {
      checkId(link.materialId);
      if (seen.has(link.materialId) || !Number.isSafeInteger(link.sortOrder) || !link.material || link.material.id !== link.materialId || link.material.type !== 'materials' || link.material.state !== 'normal') throw invalid();
      seen.add(link.materialId);
      // 不猜测或补查失效材料；只使用方案详情已经公开的完整材料DTO。
      const m = link.material; if (typeof m.title !== 'string') throw invalid(); const media = gallery(m, 'materials');
      return { id: link.materialId, materialId: link.materialId, sortOrder: link.sortOrder, title: m.title, description: typeof m.description === 'string' ? m.description.slice(0, 120) : '', categoryName: m.category?.name || '', brandName: m.brand?.name || '', coverUrl: media.images[0]?.previewUrl || media.images[0]?.url || '', coverFailed: false };
    });
  }
  return result;
}
// 灵感页按区域筛选时：只输出该区域内各方案的效果图（逐图卡片，点击仍进入所属方案详情）。
async function listPlanImages(input, scope) {
  if (Object.keys(input).some(key => !['page', 'q', 'areaId'].includes(key))) throw invalid();
  const query = { page: input.page ?? 1, pageSize: PAGE_SIZE };
  if (!Number.isSafeInteger(query.page) || query.page < 1 || query.page > 1000000) throw invalid();
  if (input.q) { if (typeof input.q !== 'string' || [...input.q].length > 100) throw invalid(); query.q = input.q; }
  if (input.areaId) query.areaId = checkId(input.areaId);
  const response = await request('/contents/plan-images', { query, scope }), data = response.data;
  if (!data || !Array.isArray(data.items) || data.page !== query.page || data.pageSize !== PAGE_SIZE || !Number.isSafeInteger(data.total) || data.total < 0 || data.items.length > PAGE_SIZE) throw invalid();
  const plain = (row, key) => { const value = row[key]; if (value === null || value === undefined || typeof value === 'string') return value || ''; throw invalid(); };
  return { items: data.items.map(row => {
    if (!row || !validId(row.planId) || !validId(row.mediaId) || typeof row.title !== 'string') throw invalid();
    const url = '/api/v1/media/' + row.mediaId + '/content?ownerType=plan&ownerId=' + row.planId;
    if (row.url !== url) throw invalid();
    const areaTag = row.areaTag === null || row.areaTag === undefined ? null : tag(row.areaTag, 'area');
    if (!Array.isArray(row.styles)) throw invalid();
    const styles = row.styles.map(item => tag(item, 'style'));
    return { key: row.planId + '-' + row.mediaId, id: row.planId, planId: row.planId, mediaId: row.mediaId, title: row.title, description: '', designerName: designerName(row.designerName), area: plain(row, 'area'), address: plain(row, 'address'), styles, areaTag, tags: [], coverUrl: mediaUrl({ url }, toScreenUrl(url)), detailSrc: mediaUrl({ url }, url + '&size=original'), ownerId: row.planId, coverFailed: false };
  }), page: data.page, total: data.total, pageSize: PAGE_SIZE, requestId: response.requestId };
}
async function list(type, input = {}, scope) {
  typeName(type);
  if (type === 'plans' && input.areaId) return listPlanImages(input, scope);
  if (Object.keys(input).some(key => !['page', 'q', 'sceneId', 'styleId', 'tagIds'].includes(key))) throw invalid();
  const query = { page: input.page ?? 1, pageSize: PAGE_SIZE };
  if (!Number.isSafeInteger(query.page) || query.page < 1 || query.page > 1000000) throw invalid();
  if (input.q) { if (typeof input.q !== 'string' || [...input.q].length > 100) throw invalid(); query.q = input.q; }
  for (const key of ['sceneId', 'styleId']) if (input[key]) query[key] = checkId(input[key]);
  if (input.tagIds) { if (!Array.isArray(input.tagIds) || input.tagIds.length > 100 || new Set(input.tagIds).size !== input.tagIds.length) throw invalid(); if (input.tagIds.length) query.tagIds = input.tagIds.map(checkId); }
  const response = await request('/contents/' + type, { query, scope }), data = response.data;
  if (!data || !Array.isArray(data.items) || data.page !== query.page || data.pageSize !== PAGE_SIZE || !Number.isSafeInteger(data.total) || data.total < 0 || data.items.length > PAGE_SIZE) throw invalid();
  // 方案公开封面本身是服务端480缩略图；案例旧DTO未给previewUrl，显式使用现有screen变体。
  return { items: data.items.map(row => { const item = content(row, type); const cover = toScreenUrl(item.coverUrl); return { key: String(item.id), id: item.id, title: item.title, description: item.description.slice(0, 120), designerName: item.designerName, area: item.area, address: item.address, styles: (item.tags || []).filter(t => t && t.kind === 'style'), coverUrl: type === 'cases' && cover && !cover.includes('&size=screen') ? cover + '&size=screen' : cover, coverFailed: false, tags:item.tags }; }), page: data.page, total: data.total, pageSize: PAGE_SIZE, requestId: response.requestId };
}
async function detail(type, id, scope) {
  const path = '/contents/' + typeName(type) + '/' + checkId(id);
  if (type === 'plans') {
    try { return content((await request(path,{scope,query:{view:'complete'}})).data,type,true); }
    catch (e) { if (e.status !== 400 || scope?.cancelled) throw e; }
  }
  return content((await request(path,{scope})).data,type,true);
}
module.exports = { catalog, list, detail, checkId, PAGE_SIZE };
