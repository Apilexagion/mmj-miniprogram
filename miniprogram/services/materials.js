const { request } = require('../utils/request');
const { mediaUrl } = require('../config/public');
const { validId } = require('../utils/session');
const PAGE_SIZE = 20;
const bad = () => Object.assign(new Error('材料数据格式无效，请重试'), { code: 'INVALID_RESPONSE' });
const text = value => typeof value === 'string' ? value : '';
function publicParameters(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) throw bad();
  const keys = new Set();
  return value.map(row => {
    if (!row || typeof row.key !== 'string' || !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(row.key) || keys.has(row.key) || typeof row.label !== 'string' || !row.label.trim() || [...row.label].length > 80 || typeof row.value !== 'string' || [...row.value].length > 4000 || typeof row.unit !== 'string' || [...row.unit].length > 40 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(row.label + row.value + row.unit)) throw bad();
    keys.add(row.key);
    return { key: row.key, label: row.label, value: row.value, unit: row.unit };
  }).filter(row => row.value.trim() !== '');
}
function checkId(value) { if (!validId(value)) throw Object.assign(new Error('材料编号无效'), { code: 'INVALID_ID' }); return value; }
function findCategory(catalog, id) {
  for (const parent of catalog?.categories || []) { if (parent.id === id) return parent; const child = parent.children.find(row => row.id === id); if (child) return child; }
  return null;
}
function readCatalog(data) {
  if (!data || !['categories', 'brands', 'tags', 'filters'].every(key => Array.isArray(data[key]))) throw bad();
  const category = (row, parentId) => {
    if (!row || !validId(row.id) || row.parentId !== parentId || typeof row.name !== 'string' || !row.enabled) throw bad();
    return { id: row.id, name: row.name, parentId, filter1Label: text(row.filter1Label), filter2Label: text(row.filter2Label), filter3Label: text(row.filter3Label), children: [], count: Number.isSafeInteger(row.count) ? row.count : 0 };
  };
  const categories = data.categories.map(row => {
    const parent = category(row, null); if (!Array.isArray(row.children)) throw bad();
    parent.children = row.children.map(child => { if (child.children && child.children.length) throw bad(); return category(child, parent.id); }); return parent;
  });
  const brands = data.brands.map(row => { if (!row || !validId(row.id) || typeof row.name !== 'string' || !row.enabled) throw bad(); return { id: row.id, name: row.name, count: Number.isSafeInteger(row.count) ? row.count : 0 }; });
  const filters = data.filters.map(row => {
    if (!row || !validId(row.categoryId) || !Array.isArray(row.filter1Values) || !Array.isArray(row.filter2Values) || row.filter3Values !== undefined && !Array.isArray(row.filter3Values) || ![...row.filter1Values, ...row.filter2Values, ...(row.filter3Values || [])].every(v => typeof v === 'string')) throw bad();
    const counts = key => { const src = row[key]; if (!src || typeof src !== 'object' || Array.isArray(src)) return {}; return Object.fromEntries(Object.entries(src).filter(([k,v]) => typeof k === 'string' && Number.isSafeInteger(v)).slice(0,100)); };
    const filter3Values = row.filter3Values || [];
    return { categoryId: row.categoryId, filter1Label: text(row.filter1Label), filter2Label: text(row.filter2Label), filter3Label: text(row.filter3Label), filter1Values: [...new Set(row.filter1Values)], filter2Values: [...new Set(row.filter2Values)], filter3Values: [...new Set(filter3Values)], filter1Counts: counts('filter1Counts'), filter2Counts: counts('filter2Counts'), filter3Counts: counts('filter3Counts'), valuesTruncated: row.valuesTruncated === true };
  });
  return { categories, brands, filters, tags: data.tags.map(row => ({ id: checkId(row.id), name: text(row.name) })) };
}
async function catalog(categoryId = '', scope) {
  const query = { scope: 'materials' }; if (categoryId) query.categoryId = checkId(categoryId);
  return readCatalog((await request('/catalog', { query, scope })).data);
}
function material(row) {
  if (!row || !validId(row.id) || row.type !== 'materials' || row.state !== 'normal' || typeof row.title !== 'string' || !validId(row.categoryId) || !Array.isArray(row.media) || !Array.isArray(row.tags)) throw bad();
  const safeMedia = row.media.map(file => {
    if (!file || !validId(file.id) || !['image', 'video'].includes(file.kind)) throw bad();
    const expected = '/api/v1/media/' + file.id + '/content?ownerType=material&ownerId=' + row.id;
    if (file.url !== expected) throw bad();
    if (file.previewUrl !== undefined && (file.kind !== 'image' || file.previewUrl !== expected + '&size=screen')) throw bad();
    return { id: file.id, kind: file.kind, mimeType: text(file.mimeType), sizeBytes: file.sizeBytes, sortOrder: file.sortOrder, videoCodec: text(file.videoCodec), audioCodec: text(file.audioCodec), url: file.url, previewUrl: file.previewUrl, imageUrl: file.kind === 'image' ? mediaUrl(file) + (file.previewUrl ? '&size=screen' : '') : '' };
  });
  const cover = row.cover ? safeMedia.find(file => file.id === row.cover.id && file.kind === 'image') || null : null;
  return { id: row.id, title: row.title, description: text(row.description), categoryId: row.categoryId, brandId: row.brandId,
    categoryName: text(row.category?.name), brandName: text(row.brand?.name), filter1Value: text(row.filter1Value), filter2Value: text(row.filter2Value), filter3Value: text(row.filter3Value),
    tags: row.tags.map(tag => ({ id: checkId(tag.id), name: text(tag.name) })), publicParameters: publicParameters(row.publicParameters), media: safeMedia, cover, version: row.version };
}
function attributes(row, directory, includeParameters = true) {
  const category = findCategory(directory, row.categoryId);
  const filters = [1, 2, 3].filter(n => row['filter' + n + 'Value']).map(n => ({ key: 'filter' + n, label: category?.['filter' + n + 'Label'] || '行业属性' + n, value: row['filter' + n + 'Value'], labelUnavailable: !category?.['filter' + n + 'Label'] }));
  return includeParameters ? filters.concat((row.publicParameters || []).map(field => ({ key: 'parameter-' + field.key, label: field.label, value: field.value + (field.unit ? ' ' + field.unit : ''), labelUnavailable: false }))) : filters;
}
function card(row, directory) {
  return { id: row.id, title: row.title, description: row.description.slice(0, 120), categoryName: row.categoryName, brandName: row.brandName, attributes: attributes(row, directory, false), coverUrl: row.cover ? mediaUrl(row.cover) + '&size=screen' : '', coverFailed: false };
}
async function list(query = {}, scope) {
  if (Object.keys(query).some(key => !['page', 'q', 'categoryId', 'brandId', 'brandIds', 'filter1', 'filter2', 'filter3', 'filter1Values', 'filter2Values', 'filter3Values', 'sort', 'tagIds'].includes(key))) throw bad();
  const params = { page: query.page ?? 1, pageSize: PAGE_SIZE };
  if (!Number.isSafeInteger(params.page) || params.page < 1 || params.page > 1000000) throw bad();
  for (const key of ['categoryId', 'brandId']) if (query[key]) params[key] = checkId(query[key]);
  for (const key of ['q', 'filter1', 'filter2', 'filter3']) if (query[key]) { if (typeof query[key] !== 'string' || [...query[key]].length > 100) throw Object.assign(new Error('关键词或筛选值最多100个字符'), { code: 'INVALID_QUERY' }); params[key] = query[key]; }
  for(const key of ['filter1Values','filter2Values','filter3Values'])if(query[key]?.length){if(!Array.isArray(query[key])||query[key].length>10||query[key].some(x=>typeof x!=='string'||[...x].length>100))throw bad();params[key]=JSON.stringify(query[key]);}
  if(query.brandIds?.length){if(!Array.isArray(query.brandIds)||query.brandIds.length>10)throw bad();params.brandIds=JSON.stringify(query.brandIds.map(checkId));}
  if(query.sort)params.sort=query.sort;
  if (query.tagIds) params.tagIds = query.tagIds.map(checkId);
  const response = await request('/contents/materials', { query: params, scope }); const data = response.data;
  if (!data || !Array.isArray(data.items) || data.page !== params.page || data.pageSize !== PAGE_SIZE || !Number.isSafeInteger(data.total) || data.total < 0 || data.items.length > PAGE_SIZE) throw bad();
  return { items: data.items.map(material), page: data.page, total: data.total, pageSize: PAGE_SIZE, requestId: response.requestId };
}
async function detail(id, scope) { return material((await request('/contents/materials/' + checkId(id), { scope })).data); }
module.exports = { catalog, list, detail, card, attributes, findCategory, checkId, PAGE_SIZE };
