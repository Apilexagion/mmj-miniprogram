const { mediaUrl } = require('../config/public');
const { validId } = require('./session');
const owners = { materials: 'material', plans: 'plan', cases: 'case' };
const MATERIAL_SCREEN_MIN_BYTES = 128 * 1024;
const MAX_VERSION = 4294967295;
function versionValue(value) {
  if (Number.isSafeInteger(value) && value > 0 && value <= MAX_VERSION) return String(value);
  if (typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value) && Number(value) <= MAX_VERSION) return value;
  return '';
}
function toScreenUrl(url) {
  if (typeof url !== 'string') return '';
  if (url.endsWith('&size=screen')) return url;
  const original = url.replace(/&size=original(?:&public=1&v=[1-9][0-9]{0,9}(?:&wmv=[1-9][0-9]{0,9})?)?$/, '&size=screen');
  if (original !== url) return original;
  const base = /^(https:\/\/(?:esa-api-test\.media\.mmjai\.cn|api-test\.mmjai\.cn|xcx\.mmjai\.cn))?(\/api\/v1\/media\/[1-9][0-9]{0,19}\/content\?ownerType=(?:material|plan|case|home)&ownerId=[1-9][0-9]{0,19})$/.exec(url);
  return base ? (base[1] || '') + base[2] + '&size=screen' : url;
}
function gallery(content, type) {
  const owner = Object.prototype.hasOwnProperty.call(owners, type) ? owners[type] : null, seen = new Set();
  if (!owner || !validId(content.id) || !Array.isArray(content.media)) throw new Error('内容媒体格式无效');
  const planVersion = type === 'plans' ? versionValue(content.version) : '';
  const media = content.media.map(file => {
    if (!file || !validId(file.id) || seen.has(file.id) || !['image', 'video'].includes(file.kind) || (file.kind === 'video' ? file.mimeType !== 'video/mp4' : !['image/jpeg', 'image/png', 'image/webp'].includes(file.mimeType)) || file.url !== '/api/v1/media/' + file.id + '/content?ownerType=' + owner + '&ownerId=' + content.id) throw new Error('内容媒体地址或类型无效');
    seen.add(file.id);
    if(file.previewUrl!==undefined&&(!['plans','materials'].includes(type)||file.kind!=='image'||file.previewUrl!==file.url+'&size=screen'))throw new Error('图片预览地址无效');
    const legacyPublicMatch=typeof file.originalUrl==='string'&&/^\/api\/v1\/media\/([1-9][0-9]{0,19})\/content\?ownerType=plan&ownerId=([1-9][0-9]{0,19})&size=original&public=1&v=([1-9][0-9]{0,9})$/.exec(file.originalUrl);
    const versionedMatch=typeof file.originalUrl==='string'&&/^\/api\/v1\/media\/([1-9][0-9]{0,19})\/content\?ownerType=plan&ownerId=([1-9][0-9]{0,19})&size=original&public=1&v=([1-9][0-9]{0,9})&wmv=([1-9][0-9]{0,9})$/.exec(file.originalUrl);
    const idsMatch=match=>!!match&&match[1]===file.id&&match[2]===content.id;
    const versionRange=match=>!!match&&Number(match[3])<=MAX_VERSION;
    const publicOriginal=type==='plans'&&idsMatch(legacyPublicMatch)&&versionRange(legacyPublicMatch)&&(!planVersion||legacyPublicMatch[3]===planVersion);
    const watermarkedOriginal=type==='plans'&&idsMatch(versionedMatch)&&versionRange(versionedMatch)&&Number(versionedMatch[4])<=MAX_VERSION&&!!planVersion&&!!versionValue(file.watermarkVersion)&&versionedMatch[3]===planVersion&&versionedMatch[4]===versionValue(file.watermarkVersion);
    if(file.originalUrl!==undefined&&(type!=='plans'||file.kind!=='image'||(file.originalUrl!==file.url+'&size=original'&&!publicOriginal&&!watermarkedOriginal)))throw new Error('原图地址无效');
    const url=mediaUrl(file);
    return { ...file, displayUrl:url, previewUrl:file.previewUrl?mediaUrl(file,file.previewUrl):'', originalUrl:file.originalUrl?mediaUrl(file,file.originalUrl):'' };
  });
  const cover = content.cover ? media.find(file => file.id === content.cover.id && file.kind === 'image') : null;
  if (content.cover && !cover) throw new Error('内容封面无效');
  const pictures = media.filter(file => file.kind === 'image');
  const images = (cover ? [cover, ...pictures.filter(file => file.id !== cover.id)] : pictures).map(file => ({ id: file.id, ...(type==='plans'?{ownerId:content.id,planVersion:planVersion||undefined,watermarkVersion:versionValue(file.watermarkVersion)||undefined}:{}), url: file.originalUrl||file.displayUrl, previewUrl:file.previewUrl, sizeBytes:Number.isSafeInteger(file.sizeBytes)?file.sizeBytes:null, failed: false }));
  const videos = media.filter(file => file.kind === 'video').map(file => ({ id: file.id, url: file.displayUrl, poster: cover?.previewUrl || cover?.displayUrl || '', failed: false,
    compatibility: !/^avc[13](?:\.|$)/i.test(file.videoCodec || '') || (file.audioCodec && !/^mp4a(?:\.|$)/i.test(file.audioCodec)) ? '当前视频编码可能不受此设备支持，实际播放以设备为准' : '', error: '' }));
  return { images, videos, videoCount: videos.length };
}
function materialPreview(row) {
  return !row.previewUrl && row.sizeBytes > MATERIAL_SCREEN_MIN_BYTES ? {...row,previewUrl:row.url+'&size=screen'} : row;
}
function viewerPhoto(row) {
  const preview=row.previewUrl&&row.previewUrl!==row.url?row.previewUrl:'';
  return { id:row.id, ...(row.ownerId?{ownerId:row.ownerId}:{}), ...(row.planVersion?{planVersion:row.planVersion}:{}), ...(row.watermarkVersion?{watermarkVersion:row.watermarkVersion}:{}), src:row.usingOriginal&&preview?preview:row.src||preview||row.url, detailSrc:preview?row.url:'', sizeBytes:Number.isSafeInteger(row.sizeBytes)&&row.sizeBytes>0?row.sizeBytes:null };
}
const methods = {
  stopVideos() { for (const file of this.data.videos || []) { try { wx.createVideoContext('video-' + file.id, this).stop(); } catch (_) {} } },
  onVideoPlay(event) {
    const id = event.currentTarget.dataset.id;
    if (!this.visible || !(this.data.videos || []).some(file => file.id === id && !file.failed)) { this.stopVideos(); return; }
    for (const file of this.data.videos) if (file.id !== id) { try { wx.createVideoContext('video-' + file.id, this).pause(); } catch (_) {} }
  },
  onVideoError(event) {
    if (!this.visible) return;
    const id = event.currentTarget.dataset.id, index = this.data.videos.findIndex(file => file.id === id);
    if (index >= 0) { try { wx.createVideoContext('video-' + id, this).stop(); } catch (_) {} this.setData({ ['videos[' + index + '].failed']: true, ['videos[' + index + '].error']: '视频播放失败，请检查网络或更换设备；当前视频格式可能不受支持' }); }
  },
  onImageError(event) { if (!this.visible) return; const index = this.data.images.findIndex(file => file.id === event.currentTarget.dataset.id); if (index >= 0) this.setData({ ['images[' + index + '].failed']: true }); },
  onPreview(event) { if (!this.visible) return; const picture = this.data.images.find(file => file.id === event.currentTarget.dataset.id && !file.failed); if (picture) wx.previewImage({ current: picture.url, urls: this.data.images.filter(file => !file.failed).map(file => file.url) }); }
};
module.exports = { gallery, materialPreview, viewerPhoto, toScreenUrl, methods };
