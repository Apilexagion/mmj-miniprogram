-- 017: 扩充常用区域标签预设（仅数据，不改表结构）。已存在的同名标签只校正排序，不改变启用状态。

INSERT INTO tags(kind,name,enabled,sort_order) VALUES
 ('area','单人间',1,10),
 ('area','双人间',1,20),
 ('area','三人间',1,30),
 ('area','四人间',1,40),
 ('area','多人间',1,50),
 ('area','大厅',1,60),
 ('area','包间',1,70),
 ('area','吧台',1,80),
 ('area','卡座',1,90),
 ('area','前台',1,100),
 ('area','门厅',1,110),
 ('area','走廊',1,120),
 ('area','洗手间',1,130),
 ('area','休息区',1,140),
 ('area','会议室',1,150),
 ('area','办公室',1,160),
 ('area','客厅',1,170),
 ('area','卧室',1,180),
 ('area','厨房',1,190),
 ('area','阳台',1,200),
 ('area','餐厅',1,210)
ON DUPLICATE KEY UPDATE sort_order=VALUES(sort_order);
