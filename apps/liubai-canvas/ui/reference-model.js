(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanvasReferences = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX = 10;
  var SIDES = ['right', 'left'];
  var own = Object.prototype.hasOwnProperty;

  function positiveInteger(value) {
    return Number.isSafeInteger(value) && value > 0;
  }

  function imageId(value, index) {
    if (typeof value !== 'string' || !value.trim() || value !== value.trim()) {
      throw new Error('第 ' + (index + 1) + ' 张参考图的图片标识无效。');
    }
    return value;
  }

  function anchor(value) {
    value = value && typeof value === 'object' ? value : {};
    return {
      side: SIDES.indexOf(value.side) >= 0 ? value.side : 'right',
      ratio: typeof value.ratio === 'number' && Number.isFinite(value.ratio)
        ? Math.max(0, Math.min(1, value.ratio))
        : 0.5
    };
  }

  function normalize(chat) {
    if (chat == null) chat = {};
    if (typeof chat !== 'object' || Array.isArray(chat)) {
      throw new Error('参考图任务数据无效。');
    }

    var input;
    if (own.call(chat, 'references')) {
      if (!Array.isArray(chat.references)) {
        throw new Error('参考图列表必须是数组。');
      }
      input = chat.references;
    } else if (chat.referenceId != null && chat.referenceId !== '') {
      input = [{ imageId: chat.referenceId, number: 1, anchor: chat.referenceAnchor }];
    } else {
      input = [];
    }
    if (input.length > MAX) {
      throw new Error('每个任务最多添加 ' + MAX + ' 张参考图。');
    }

    var ids = new Set();
    var numbers = new Set();
    var maxNumber = 0;
    var references = input.map(function (item, index) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error('第 ' + (index + 1) + ' 张参考图的数据无效。');
      }
      var id = imageId(item.imageId, index);
      if (ids.has(id)) throw new Error('同一张图片不能重复添加为参考图：' + id);
      if (!positiveInteger(item.number) || item.number === Number.MAX_SAFE_INTEGER) {
        throw new Error('第 ' + (index + 1) + ' 张参考图的编号必须是有效的正整数。');
      }
      if (numbers.has(item.number)) throw new Error('参考图编号重复：@图' + item.number);
      ids.add(id);
      numbers.add(item.number);
      maxNumber = Math.max(maxNumber, item.number);
      return { imageId: id, number: item.number, anchor: anchor(item.anchor) };
    });

    var next = positiveInteger(chat.nextReferenceNumber) ? chat.nextReferenceNumber : 1;
    return {
      references: references,
      nextReferenceNumber: Math.max(next, maxNumber + 1)
    };
  }

  function mentionNumbers(prompt) {
    var text = prompt == null ? '' : String(prompt);
    var result = [];
    var seen = new Set();
    var pattern = /@图(\d+)/g;
    var match;
    while ((match = pattern.exec(text))) {
      var number = Number(match[1]);
      // Live typing must never throw. Unsafe values (including Infinity for a
      // very long token) remain missing references: normalize never accepts them.
      if (!seen.has(number)) {
        seen.add(number);
        result.push(number);
      }
    }
    return result;
  }

  function missingMentions(prompt, references) {
    var available = new Set((references || []).map(function (item) { return item.number; }));
    return mentionNumbers(prompt).filter(function (number) { return !available.has(number); });
  }

  function composePrompt(prompt, references) {
    var text = prompt == null ? '' : String(prompt);
    var items = references || [];
    var missing = missingMentions(text, items);
    if (missing.length) {
      if (missing.some(function (number) { return !Number.isSafeInteger(number); })) {
        throw new Error('提示词中的参考图编号无效或过长，请从参考图列表重新插入引用。');
      }
      throw new Error('提示词引用了未添加的参考图：' + missing.map(function (number) {
        return '@图' + number;
      }).join('、') + '。请重新添加对应图片，或修改提示词。');
    }
    if (!items.length) return text;

    var lines = items.map(function (item, index) {
      var title = typeof item.title === 'string' ? item.title.replace(/[\r\n]+/g, ' ').trim() : '';
      return '@图' + item.number + ' 对应本次上传的第 ' + (index + 1) + ' 张图片'
        + (title ? '（文件名称：' + JSON.stringify(title) + '）' : '') + '。';
    });
    return text + '\n\n【参考图与提示词的对应关系】\n'
      + lines.join('\n')
      + '\n请按以上对应关系理解提示词中的 @图编号，按提示词指定的用途使用对应图片。'
      + '未在提示词中单独提及的已上传图片仍作为整体参考。'
      + '文件名称仅用于区分图片。';
  }

  return Object.freeze({
    MAX: MAX,
    normalize: normalize,
    mentionNumbers: mentionNumbers,
    missingMentions: missingMentions,
    composePrompt: composePrompt
  });
});
