// 方向交给微信和系统处理；这里只读取显示区域，不启动陀螺仪或修改旋转锁。
function viewport(info) {
  const w = info || wx.getWindowInfo();
  const width = w.windowWidth || 375, height = w.windowHeight || 667;
  const safe = w.safeArea;
  const left = safe ? Math.max(0, safe.left || 0) : 0;
  const right = safe ? Math.max(0, (w.screenWidth || width) - (safe.right ?? width)) : 0;
  const bottom = safe ? Math.max(0, (w.screenHeight || height) - safe.bottom) : 0;
  return { width, height, landscape: width > height, safeLeft: left, safeRight: right, safeBottom: bottom, contentWidth: Math.max(1, width - left - right) };
}
module.exports = { viewport };
