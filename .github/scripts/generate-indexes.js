#!/usr/bin/env node
/*
 * 为静态站点生成 Apache 风格目录索引。
 *
 * 行为：
 *   1. 遍历仓库目录，为每个目录生成/更新 index.html（使用 .github/templates/index.html.tmpl）。
 *   2. 目录的 Last modified 取子项中最新的一次 git 提交时间；文件大小用真实字节数。
 *   3. 以 Apache 风格 HTML 4.01 Strict DOCTYPE 开头的 index.html 视为自动生成、可覆盖；
 *      其它 index.html 视为手写页面，跳过不覆盖。
 *   4. 默认排除 .git、.github、.worker、assets、node_modules：既不生成索引，也不在列表中显示。
 *   5. 另有两条过滤规则（文件仍然存在、只是不进索引）：
 *      - Apache 默认 IndexIgnore：点文件、*~、#*#、HEADER*、README*、RCS、CVS、*,v、*,t
 *      - GitHub Pages 元文件：404.html、404.md、CNAME、_config.yml、Gemfile 等
 *   6. index.html 自身也不进索引：目录里有 index.html 时服务器直接返回它，根本不会走 mod_autoindex。
 *
 * 可用环境变量：
 *   INDEX_ROOT             仓库根目录（默认脚本上两级）
 *   INDEX_PATH_PREFIX      页面标题里的站点路径前缀（默认 /.well-known）
 *   INDEX_EXCLUDE          排除的目录名，逗号分隔（默认 .git,.github,.worker,assets,node_modules）
 *   INDEX_SERVER_SOFTWARE  页脚服务器软件（默认 Apache/2.2.8 (Unix)）
 *   INDEX_SERVER_NAME      页脚主机名（默认 stevezmt.top）
 *   INDEX_SERVER_PORT      页脚端口（默认 443）
 */
'use strict';

var fs = require('fs');
var path = require('path');
var cp = require('child_process');

var REPO_ROOT = path.resolve(process.env.INDEX_ROOT || path.join(__dirname, '..', '..'));
var TEMPLATE_FILE = path.join(REPO_ROOT, '.github', 'templates', 'index.html.tmpl');

// 生成页面的识别依据：Apache 输出的 HTML 4.01 Strict DOCTYPE，几乎不会有手写页面这么写。
var GENERATED_DOCTYPE = '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN"';
// 模板里的维护说明，只留在模板中，不写进生成的页面。
var NOTES_PATTERN = /<!-- apache-index-notes[\s\S]*?-->\r?\n?/;
var PATH_PREFIX = normalizePrefix(process.env.INDEX_PATH_PREFIX || '/.well-known');
var SERVER_SOFTWARE = process.env.INDEX_SERVER_SOFTWARE || 'Apache/2.2.8 (Unix)';
var SERVER_NAME = process.env.INDEX_SERVER_NAME || 'stevezmt.top';
var SERVER_PORT = process.env.INDEX_SERVER_PORT || '443';
var EXCLUDED = parseList(process.env.INDEX_EXCLUDE || '.git,.github,.worker,assets,node_modules');
// GitHub Pages 用来发布站点的元文件，属于构建/托管配置，不是站点内容。
var GITHUB_PAGES_META = [
  '404.html', '404.htm', '404.md',
  'cname',
  '_config.yml', '_config.yaml',
  'gemfile', 'gemfile.lock'
];
// .nojekyll 之类以点开头的文件由下面的点文件规则覆盖。

// 目录索引页本身不进列表：有 index.html 的目录会被服务器直接返回该文件，不会生成目录列表。
// 顺带避免生成的 index.html 反复抬高所属目录的 Last modified——每次生成都会改写这个文件。
var SELF_INDEX = 'index.html';

// ---- 图标对照表：逐条对齐 Apache 默认 autoindex.conf ----
//
// 匹配顺序与 mod_autoindex 一致：
//   1. AddIcon（文件名 / 后缀，按配置里的先后顺序命中）
//   2. AddIconByType / AddIconByEncoding（按 Content-Type；静态页面拿不到 MIME，用扩展名近似）
//   3. DefaultIcon -> unknown.gif
//
// 依据：conf/extra/httpd-autoindex.conf.in 34-67 行（2.2.8 与 2.4.66 的 AddIcon 部分逐字一致）；
// Ubuntu 的 /etc/apache2/mods-available/autoindex.conf 追加了 .ogg / .ogm 与整套 ODF。

// AddIcon：图标 -> 后缀。
var PATH_ICONS = [
  ['binary.gif', 'bin exe'],
  ['binhex.gif', 'hqx'],
  ['tar.gif', 'tar'],
  ['world2.gif', 'wrl wrl.gz vrml vrm iv'],
  ['compressed.gif', 'z tgz gz zip'],
  ['a.gif', 'ps ai eps'],
  ['layout.gif', 'html shtml htm pdf'],
  ['text.gif', 'txt'],
  ['c.gif', 'c'],
  ['p.gif', 'pl py'],
  ['f.gif', 'for'],
  ['dvi.gif', 'dvi'],
  ['uuencoded.gif', 'uu'],
  ['script.gif', 'conf sh shar csh ksh tcl'],
  ['tex.gif', 'tex'],
  ['sound2.gif', 'ogg'],
  ['movie.gif', 'ogm'],
  // Ubuntu 追加
  ['odf6odt-20x22.png', 'odt'],
  ['odf6ods-20x22.png', 'ods'],
  ['odf6odp-20x22.png', 'odp'],
  ['odf6odg-20x22.png', 'odg'],
  ['odf6odc-20x22.png', 'odc'],
  ['odf6odf-20x22.png', 'odf'],
  ['odf6odb-20x22.png', 'odb'],
  ['odf6odi-20x22.png', 'odi'],
  ['odf6odm-20x22.png', 'odm'],
  ['odf6ott-20x22.png', 'ott'],
  ['odf6ots-20x22.png', 'ots'],
  ['odf6otp-20x22.png', 'otp'],
  ['odf6otg-20x22.png', 'otg'],
  ['odf6otc-20x22.png', 'otc'],
  ['odf6otf-20x22.png', 'otf'],
  ['odf6oti-20x22.png', 'oti'],
  ['odf6oth-20x22.png', 'oth']
];

// AddIcon 里的完整文件名规则（大小写不敏感）。
var NAME_ICONS = [
  ['hand.right.gif', 'readme'],
  ['bomb.gif', 'core']
];

// AddIconByType 的近似：text/* image/* audio/* video/*。
var TYPE_ICONS = [
  ['text.gif', 'md markdown csv css'],
  ['image2.gif', 'png jpg jpeg gif bmp webp ico tif tiff svg avif heic heif jxl'],
  ['sound2.gif', 'mp3 wav m4a aac flac opus oga weba'],
  ['movie.gif', 'mp4 m4v mkv webm mov avi mpg mpeg m2ts ogv']
];

var PATH_ICON_MAP = buildIconMap(PATH_ICONS);
var NAME_ICON_MAP = buildIconMap(NAME_ICONS);
var TYPE_ICON_MAP = buildIconMap(TYPE_ICONS);

function buildIconMap(groups) {
  var map = {};
  for (var i = 0; i < groups.length; i += 1) {
    var keys = groups[i][1].split(' ');
    for (var j = 0; j < keys.length; j += 1) {
      map[keys[j]] = groups[i][0];
    }
  }
  return map;
}

function normalizePrefix(value) {
  value = String(value || '').replace(/\/+$/, '');
  if (!value) {
    return '';
  }
  return value.charAt(0) === '/' ? value : '/' + value;
}

function parseList(value) {
  var parts = String(value || '').split(',');
  var result = [];
  for (var i = 0; i < parts.length; i += 1) {
    var item = parts[i].replace(/^\s+|\s+$/g, '');
    if (item) {
      result.push(item);
    }
  }
  return result;
}

function isExcluded(name) {
  var lower = name.toLowerCase();
  for (var i = 0; i < EXCLUDED.length; i += 1) {
    if (EXCLUDED[i].toLowerCase() === lower) {
      return true;
    }
  }
  return false;
}

// 是否不出现在索引里。规则 = GitHub Pages 元文件 + 显式排除目录 + Apache 默认 IndexIgnore。
function isIgnored(name) {
  var lower = name.toLowerCase();
  var i;

  for (i = 0; i < GITHUB_PAGES_META.length; i += 1) {
    if (GITHUB_PAGES_META[i] === lower) {
      return true;
    }
  }

  if (lower === SELF_INDEX) {
    return true;
  }

  if (isExcluded(lower)) {
    return true;
  }

  // IndexIgnore .??*  —— 所有点文件/点目录
  if (lower.charAt(0) === '.') {
    return true;
  }
  // IndexIgnore *~ #*#  —— 编辑器备份与临时文件
  if (lower.charAt(lower.length - 1) === '~') {
    return true;
  }
  if (lower.charAt(0) === '#' && lower.charAt(lower.length - 1) === '#') {
    return true;
  }
  // IndexIgnore HEADER* README*
  if (lower.indexOf('header') === 0 || lower.indexOf('readme') === 0) {
    return true;
  }
  // IndexIgnore RCS CVS
  if (lower === 'rcs' || lower === 'cvs') {
    return true;
  }
  // IndexIgnore *,v *,t
  return /,[vt]$/.test(lower);
}

function displayPath(rel) {
  var suffix = rel ? rel + '/' : '';
  return PATH_PREFIX ? PATH_PREFIX + '/' + suffix : '/' + suffix;
}

function iconBase(rel) {
  var depth = rel ? rel.split('/').length : 0;
  var up = '';
  for (var i = 0; i < depth; i += 1) {
    up += '../';
  }
  return up + 'assets/icons/';
}

function iconFor(name) {
  var lower = name.toLowerCase();
  if (NAME_ICON_MAP[lower]) {
    return NAME_ICON_MAP[lower];
  }
  var byPath = pathIcon(lower);
  if (byPath) {
    return byPath;
  }
  var dot = lower.lastIndexOf('.');
  if (dot >= 0) {
    var byType = TYPE_ICON_MAP[lower.slice(dot + 1)];
    if (byType) {
      return byType;
    }
  }
  return 'unknown.gif';
}

// AddIcon 的后缀匹配。.wrl.gz 是唯一声明的多段后缀，必须排在 .gz 之前命中。
function pathIcon(lower) {
  if (lower.length > 7 && lower.slice(-7) === '.wrl.gz') {
    return 'world2.gif';
  }
  var dot = lower.lastIndexOf('.');
  if (dot < 0) {
    return '';
  }
  return PATH_ICON_MAP[lower.slice(dot + 1)] || '';
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function encodeSegment(name) {
  return encodeURIComponent(name);
}

function pad2(value) {
  return (value < 10 ? '0' : '') + value;
}

function formatTime(seconds) {
  if (!seconds) {
    return '-';
  }
  var date = new Date(seconds * 1000);
  return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate()) +
    ' ' + pad2(date.getUTCHours()) + ':' + pad2(date.getUTCMinutes());
}

function humanSize(bytes) {
  if (bytes < 1024) {
    return String(bytes);
  }
  var units = ['K', 'M', 'G', 'T'];
  var value = bytes / 1024;
  var unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  var text = value >= 10 ? String(Math.round(value)) : value.toFixed(1);
  if (text.length > 2 && text.slice(-2) === '.0') {
    text = text.slice(0, -2);
  }
  return text + units[unit];
}

// 自然排序：file2 排在 file10 之前，忽略大小写。
function naturalCompare(a, b) {
  a = String(a === null || a === undefined ? '' : a).toLowerCase();
  b = String(b === null || b === undefined ? '' : b).toLowerCase();
  var i = 0;
  var j = 0;

  while (i < a.length && j < b.length) {
    var ca = a.charCodeAt(i);
    var cb = b.charCodeAt(j);
    if (ca >= 48 && ca <= 57 && cb >= 48 && cb <= 57) {
      var na = 0;
      var nb = 0;
      while (i < a.length && a.charCodeAt(i) >= 48 && a.charCodeAt(i) <= 57) {
        na = na * 10 + (a.charCodeAt(i) - 48);
        i += 1;
      }
      while (j < b.length && b.charCodeAt(j) >= 48 && b.charCodeAt(j) <= 57) {
        nb = nb * 10 + (b.charCodeAt(j) - 48);
        j += 1;
      }
      if (na !== nb) {
        return na < nb ? -1 : 1;
      }
      continue;
    }
    if (ca !== cb) {
      return ca < cb ? -1 : 1;
    }
    i += 1;
    j += 1;
  }

  if (i < a.length) {
    return 1;
  }
  if (j < b.length) {
    return -1;
  }
  return 0;
}

// 一次性读取全仓库每个路径最近一次提交时间（Unix 秒）。失败时返回空表，回退到文件 mtime。
function readGitTimes() {
  var output;
  try {
    output = cp.execFileSync('git', ['log', '--format=@%ct', '--name-only', '--no-renames', '--relative'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch (error) {
    console.log('warning: 读取 git 历史失败，改用文件系统时间：' + error.message);
    return {};
  }

  var times = {};
  var lines = output.split(/\r?\n/);
  var current = 0;
  for (var i = 0; i < lines.length; i += 1) {
    var line = lines[i];
    if (!line) {
      continue;
    }
    if (line.charAt(0) === '@') {
      current = parseInt(line.slice(1), 10) || 0;
      continue;
    }
    var key = line.replace(/\\/g, '/');
    if (!Object.prototype.hasOwnProperty.call(times, key)) {
      times[key] = current;
    }
  }
  return times;
}

function scan(rel) {
  var abs = rel ? path.join(REPO_ROOT, rel) : REPO_ROOT;
  var names = fs.readdirSync(abs).sort();
  var node = {
    rel: rel,
    files: [],
    dirs: [],
    ownTime: 0,
    maxTime: 0
  };

  try {
    node.ownTime = Math.floor(fs.statSync(abs).mtimeMs / 1000);
  } catch (error) {
    node.ownTime = 0;
  }

  for (var i = 0; i < names.length; i += 1) {
    var name = names[i];
    var childRel = rel ? rel + '/' + name : name;
    var stat;
    try {
      stat = fs.lstatSync(path.join(abs, name));
    } catch (error) {
      continue;
    }

    if (isIgnored(name)) {
      continue;
    }

    if (stat.isDirectory()) {
      node.dirs.push(scan(childRel));
      continue;
    }

    node.files.push({
      name: name,
      rel: childRel,
      size: stat.size,
      mtime: Math.floor(stat.mtimeMs / 1000)
    });
  }

  return node;
}

function computeTimes(node, gitTimes) {
  var max = 0;
  var i;

  for (i = 0; i < node.files.length; i += 1) {
    var file = node.files[i];
    file.time = gitTimes[file.rel] || file.mtime;
    if (file.time > max) {
      max = file.time;
    }
  }

  for (i = 0; i < node.dirs.length; i += 1) {
    var childTime = computeTimes(node.dirs[i], gitTimes);
    if (childTime > max) {
      max = childTime;
    }
  }

  node.maxTime = max || node.ownTime;
  return node.maxTime;
}

function hasGeneratedDoctype(text) {
  var head = text.replace(/^\uFEFF/, '').replace(/^\s+/, '').slice(0, GENERATED_DOCTYPE.length);
  return head.toUpperCase() === GENERATED_DOCTYPE.toUpperCase();
}

function hasCustomIndex(node) {
  var file = path.join(REPO_ROOT, node.rel, 'index.html');
  if (!fs.existsSync(file)) {
    return false;
  }
  return !hasGeneratedDoctype(fs.readFileSync(file, 'utf8'));
}

function buildRow(row) {
  var attrs = ' data-name="' + escapeHtml(row.sortName) + '"';
  if (row.time) {
    attrs += ' data-mtime="' + row.time + '"';
  }
  attrs += ' data-size="' + escapeHtml(row.sizeAttr) + '"';
  if (row.fixed) {
    attrs += ' data-fixed="1"';
  }
  return '<tr' + attrs + '>\n' +
    '     <td valign="top"><img src="' + row.icon + '" alt="' + row.alt + '"></td>\n' +
    '     <td><a href="' + escapeHtml(row.href) + '">' + escapeHtml(row.label) + '</a></td>\n' +
    '     <td align="right">' + escapeHtml(row.timeText) + '</td>\n' +
    '     <td align="right">' + escapeHtml(row.sizeText) + '</td>\n' +
    '     <td>&nbsp;</td>\n' +
    '</tr>';
}

function applyTemplate(template, values) {
  var result = template;
  for (var key in values) {
    if (Object.prototype.hasOwnProperty.call(values, key)) {
      result = result.split('{{' + key + '}}').join(values[key]);
    }
  }
  return result;
}

function processDir(node, template, gitTimes, stats) {
  var i;

  for (i = 0; i < node.dirs.length; i += 1) {
    processDir(node.dirs[i], template, gitTimes, stats);
  }

  if (hasCustomIndex(node)) {
    stats.skipped += 1;
    console.log('skip (手写 index.html): ' + displayPath(node.rel));
    return;
  }

  var iconRoot = iconBase(node.rel);
  var entries = [];

  for (i = 0; i < node.dirs.length; i += 1) {
    var dir = node.dirs[i];
    var dirName = dir.rel.split('/').pop();
    entries.push({
      sortName: dirName + '/',
      label: dirName + '/',
      href: encodeSegment(dirName) + '/',
      icon: iconRoot + 'folder.gif',
      alt: '[DIR]',
      time: dir.maxTime,
      timeText: formatTime(dir.maxTime),
      sizeAttr: '',
      sizeText: '-'
    });
  }

  for (i = 0; i < node.files.length; i += 1) {
    var file = node.files[i];
    entries.push({
      sortName: file.name,
      label: file.name,
      href: encodeSegment(file.name),
      icon: iconRoot + iconFor(file.name),
      alt: '[   ]',
      time: file.time,
      timeText: formatTime(file.time),
      sizeAttr: String(file.size),
      sizeText: humanSize(file.size)
    });
  }

  entries.sort(function (a, b) {
    return naturalCompare(a.sortName, b.sortName);
  });

  var rows = [
    buildRow({
      sortName: './',
      label: './',
      href: './',
      icon: iconRoot + 'folder.gif',
      alt: '[DIR]',
      time: '-',
      timeText: '-',
      sizeAttr: '',
      sizeText: '-',
      fixed: true
    }),
    buildRow({
      sortName: '../',
      label: '../',
      href: '../',
      icon: iconRoot + 'folder.gif',
      alt: '[DIR]',
      time: 0,
      timeText: '-',
      sizeAttr: '',
      sizeText: '-',
      fixed: true
    })
  ]; // change here if u like 'Parent Directory'

  for (i = 0; i < entries.length; i += 1) {
    rows.push(buildRow(entries[i]));
  }

  var html = applyTemplate(template, {
    PATH: escapeHtml(displayPath(node.rel)),
    ICON_BASE: iconRoot,
    ROWS: rows.join('\n'),
    SERVER_SOFTWARE: escapeHtml(SERVER_SOFTWARE),
    SERVER_NAME: escapeHtml(SERVER_NAME),
    SERVER_PORT: escapeHtml(SERVER_PORT)
  });

  fs.writeFileSync(path.join(REPO_ROOT, node.rel, 'index.html'), html, 'utf8');
  stats.written += 1;
  console.log('write ' + displayPath(node.rel));
}

function main() {
  if (!fs.existsSync(TEMPLATE_FILE)) {
    console.error('找不到模板：' + TEMPLATE_FILE);
    process.exitCode = 1;
    return;
  }

  var template = fs.readFileSync(TEMPLATE_FILE, 'utf8');
  if (!hasGeneratedDoctype(template)) {
    console.error('模板必须以 Apache 风格的 HTML 4.01 Strict DOCTYPE 开头，生成器靠它区分自动生成页面和手写页面。');
    process.exitCode = 1;
    return;
  }

  template = template.replace(NOTES_PATTERN, '');

  var gitTimes = readGitTimes();
  var tree = scan('');
  computeTimes(tree, gitTimes);

  var stats = { written: 0, skipped: 0 };
  processDir(tree, template, gitTimes, stats);

  console.log('完成：写入 ' + stats.written + ' 个 index.html，跳过 ' + stats.skipped + ' 个手写页面。');
}

main();
