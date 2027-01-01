// @bun
var __commonJS = (cb, mod) => () => (mod || cb((mod = { exports: {} }).exports, mod), mod.exports);
var __require = import.meta.require;

// ../voxloom/node_modules/qrcode/lib/can-promise.js
var require_can_promise = __commonJS(function(exports, module) {
  module.exports = function() {
    return typeof Promise === "function" && Promise.prototype && Promise.prototype.then;
  };
});

// ../voxloom/node_modules/qrcode/lib/core/utils.js
var require_utils = __commonJS(function(exports) {
  var toSJISFunction;
  var CODEWORDS_COUNT = [
    0,
    26,
    44,
    70,
    100,
    134,
    172,
    196,
    242,
    292,
    346,
    404,
    466,
    532,
    581,
    655,
    733,
    815,
    901,
    991,
    1085,
    1156,
    1258,
    1364,
    1474,
    1588,
    1706,
    1828,
    1921,
    2051,
    2185,
    2323,
    2465,
    2611,
    2761,
    2876,
    3034,
    3196,
    3362,
    3532,
    3706
  ];
  exports.getSymbolSize = function getSymbolSize(version) {
    if (!version)
      throw new Error('"version" cannot be null or undefined');
    if (version < 1 || version > 40)
      throw new Error('"version" should be in range from 1 to 40');
    return version * 4 + 17;
  };
  exports.getSymbolTotalCodewords = function getSymbolTotalCodewords(version) {
    return CODEWORDS_COUNT[version];
  };
  exports.getBCHDigit = function(data) {
    let digit = 0;
    while (data !== 0) {
      digit++;
      data >>>= 1;
    }
    return digit;
  };
  exports.setToSJISFunction = function setToSJISFunction(f) {
    if (typeof f !== "function") {
      throw new Error('"toSJISFunc" is not a valid function.');
    }
    toSJISFunction = f;
  };
  exports.isKanjiModeEnabled = function() {
    return typeof toSJISFunction !== "undefined";
  };
  exports.toSJIS = function toSJIS(kanji) {
    return toSJISFunction(kanji);
  };
});

// ../voxloom/node_modules/qrcode/lib/core/error-correction-level.js
var require_error_correction_level = __commonJS(function(exports) {
  exports.L = { bit: 1 };
  exports.M = { bit: 0 };
  exports.Q = { bit: 3 };
  exports.H = { bit: 2 };
  function fromString(string) {
    if (typeof string !== "string") {
      throw new Error("Param is not a string");
    }
    const lcStr = string.toLowerCase();
    switch (lcStr) {
      case "l":
      case "low":
        return exports.L;
      case "m":
      case "medium":
        return exports.M;
      case "q":
      case "quartile":
        return exports.Q;
      case "h":
      case "high":
        return exports.H;
      default:
        throw new Error("Unknown EC Level: " + string);
    }
  }
  exports.isValid = function isValid(level) {
    return level && typeof level.bit !== "undefined" && level.bit >= 0 && level.bit < 4;
  };
  exports.from = function from(value, defaultValue) {
    if (exports.isValid(value)) {
      return value;
    }
    try {
      return fromString(value);
    } catch (e) {
      return defaultValue;
    }
  };
});

// ../voxloom/node_modules/qrcode/lib/core/bit-buffer.js
var require_bit_buffer = __commonJS(function(exports, module) {
  function BitBuffer() {
    this.buffer = [];
    this.length = 0;
  }
  BitBuffer.prototype = {
    get: function(index) {
      const bufIndex = Math.floor(index / 8);
      return (this.buffer[bufIndex] >>> 7 - index % 8 & 1) === 1;
    },
    put: function(num, length) {
      for (let i = 0;i < length; i++) {
        this.putBit((num >>> length - i - 1 & 1) === 1);
      }
    },
    getLengthInBits: function() {
      return this.length;
    },
    putBit: function(bit) {
      const bufIndex = Math.floor(this.length / 8);
      if (this.buffer.length <= bufIndex) {
        this.buffer.push(0);
      }
      if (bit) {
        this.buffer[bufIndex] |= 128 >>> this.length % 8;
      }
      this.length++;
    }
  };
  module.exports = BitBuffer;
});

// ../voxloom/node_modules/qrcode/lib/core/bit-matrix.js
var require_bit_matrix = __commonJS(function(exports, module) {
  function BitMatrix(size) {
    if (!size || size < 1) {
      throw new Error("BitMatrix size must be defined and greater than 0");
    }
    this.size = size;
    this.data = new Uint8Array(size * size);
    this.reservedBit = new Uint8Array(size * size);
  }
  BitMatrix.prototype.set = function(row, col, value, reserved) {
    const index = row * this.size + col;
    this.data[index] = value;
    if (reserved)
      this.reservedBit[index] = true;
  };
  BitMatrix.prototype.get = function(row, col) {
    return this.data[row * this.size + col];
  };
  BitMatrix.prototype.xor = function(row, col, value) {
    this.data[row * this.size + col] ^= value;
  };
  BitMatrix.prototype.isReserved = function(row, col) {
    return this.reservedBit[row * this.size + col];
  };
  module.exports = BitMatrix;
});

// ../voxloom/node_modules/qrcode/lib/core/alignment-pattern.js
var require_alignment_pattern = __commonJS(function(exports) {
  var getSymbolSize = require_utils().getSymbolSize;
  exports.getRowColCoords = function getRowColCoords(version) {
    if (version === 1)
      return [];
    const posCount = Math.floor(version / 7) + 2;
    const size = getSymbolSize(version);
    const intervals = size === 145 ? 26 : Math.ceil((size - 13) / (2 * posCount - 2)) * 2;
    const positions = [size - 7];
    for (let i = 1;i < posCount - 1; i++) {
      positions[i] = positions[i - 1] - intervals;
    }
    positions.push(6);
    return positions.reverse();
  };
  exports.getPositions = function getPositions(version) {
    const coords = [];
    const pos = exports.getRowColCoords(version);
    const posLength = pos.length;
    for (let i = 0;i < posLength; i++) {
      for (let j = 0;j < posLength; j++) {
        if (i === 0 && j === 0 || i === 0 && j === posLength - 1 || i === posLength - 1 && j === 0) {
          continue;
        }
        coords.push([pos[i], pos[j]]);
      }
    }
    return coords;
  };
});

// ../voxloom/node_modules/qrcode/lib/core/finder-pattern.js
var require_finder_pattern = __commonJS(function(exports) {
  var getSymbolSize = require_utils().getSymbolSize;
  var FINDER_PATTERN_SIZE = 7;
  exports.getPositions = function getPositions(version) {
    const size = getSymbolSize(version);
    return [
      [0, 0],
      [size - FINDER_PATTERN_SIZE, 0],
      [0, size - FINDER_PATTERN_SIZE]
    ];
  };
});

// ../voxloom/node_modules/qrcode/lib/core/mask-pattern.js
var require_mask_pattern = __commonJS(function(exports) {
  exports.Patterns = {
    PATTERN000: 0,
    PATTERN001: 1,
    PATTERN010: 2,
    PATTERN011: 3,
    PATTERN100: 4,
    PATTERN101: 5,
    PATTERN110: 6,
    PATTERN111: 7
  };
  var PenaltyScores = {
    N1: 3,
    N2: 3,
    N3: 40,
    N4: 10
  };
  exports.isValid = function isValid(mask) {
    return mask != null && mask !== "" && !isNaN(mask) && mask >= 0 && mask <= 7;
  };
  exports.from = function from(value) {
    return exports.isValid(value) ? parseInt(value, 10) : undefined;
  };
  exports.getPenaltyN1 = function getPenaltyN1(data) {
    const size = data.size;
    let points = 0;
    let sameCountCol = 0;
    let sameCountRow = 0;
    let lastCol = null;
    let lastRow = null;
    for (let row = 0;row < size; row++) {
      sameCountCol = sameCountRow = 0;
      lastCol = lastRow = null;
      for (let col = 0;col < size; col++) {
        let module2 = data.get(row, col);
        if (module2 === lastCol) {
          sameCountCol++;
        } else {
          if (sameCountCol >= 5)
            points += PenaltyScores.N1 + (sameCountCol - 5);
          lastCol = module2;
          sameCountCol = 1;
        }
        module2 = data.get(col, row);
        if (module2 === lastRow) {
          sameCountRow++;
        } else {
          if (sameCountRow >= 5)
            points += PenaltyScores.N1 + (sameCountRow - 5);
          lastRow = module2;
          sameCountRow = 1;
        }
      }
      if (sameCountCol >= 5)
        points += PenaltyScores.N1 + (sameCountCol - 5);
      if (sameCountRow >= 5)
        points += PenaltyScores.N1 + (sameCountRow - 5);
    }
    return points;
  };
  exports.getPenaltyN2 = function getPenaltyN2(data) {
    const size = data.size;
    let points = 0;
    for (let row = 0;row < size - 1; row++) {
      for (let col = 0;col < size - 1; col++) {
        const last = data.get(row, col) + data.get(row, col + 1) + data.get(row + 1, col) + data.get(row + 1, col + 1);
        if (last === 4 || last === 0)
          points++;
      }
    }
    return points * PenaltyScores.N2;
  };
  exports.getPenaltyN3 = function getPenaltyN3(data) {
    const size = data.size;
    let points = 0;
    let bitsCol = 0;
    let bitsRow = 0;
    for (let row = 0;row < size; row++) {
      bitsCol = bitsRow = 0;
      for (let col = 0;col < size; col++) {
        bitsCol = bitsCol << 1 & 2047 | data.get(row, col);
        if (col >= 10 && (bitsCol === 1488 || bitsCol === 93))
          points++;
        bitsRow = bitsRow << 1 & 2047 | data.get(col, row);
        if (col >= 10 && (bitsRow === 1488 || bitsRow === 93))
          points++;
      }
    }
    return points * PenaltyScores.N3;
  };
  exports.getPenaltyN4 = function getPenaltyN4(data) {
    let darkCount = 0;
    const modulesCount = data.data.length;
    for (let i = 0;i < modulesCount; i++)
      darkCount += data.data[i];
    const k = Math.abs(Math.ceil(darkCount * 100 / modulesCount / 5) - 10);
    return k * PenaltyScores.N4;
  };
  function getMaskAt(maskPattern, i, j) {
    switch (maskPattern) {
      case exports.Patterns.PATTERN000:
        return (i + j) % 2 === 0;
      case exports.Patterns.PATTERN001:
        return i % 2 === 0;
      case exports.Patterns.PATTERN010:
        return j % 3 === 0;
      case exports.Patterns.PATTERN011:
        return (i + j) % 3 === 0;
      case exports.Patterns.PATTERN100:
        return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
      case exports.Patterns.PATTERN101:
        return i * j % 2 + i * j % 3 === 0;
      case exports.Patterns.PATTERN110:
        return (i * j % 2 + i * j % 3) % 2 === 0;
      case exports.Patterns.PATTERN111:
        return (i * j % 3 + (i + j) % 2) % 2 === 0;
      default:
        throw new Error("bad maskPattern:" + maskPattern);
    }
  }
  exports.applyMask = function applyMask(pattern, data) {
    const size = data.size;
    for (let col = 0;col < size; col++) {
      for (let row = 0;row < size; row++) {
        if (data.isReserved(row, col))
          continue;
        data.xor(row, col, getMaskAt(pattern, row, col));
      }
    }
  };
  exports.getBestMask = function getBestMask(data, setupFormatFunc) {
    const numPatterns = Object.keys(exports.Patterns).length;
    let bestPattern = 0;
    let lowerPenalty = Infinity;
    for (let p = 0;p < numPatterns; p++) {
      setupFormatFunc(p);
      exports.applyMask(p, data);
      const penalty = exports.getPenaltyN1(data) + exports.getPenaltyN2(data) + exports.getPenaltyN3(data) + exports.getPenaltyN4(data);
      exports.applyMask(p, data);
      if (penalty < lowerPenalty) {
        lowerPenalty = penalty;
        bestPattern = p;
      }
    }
    return bestPattern;
  };
});

// ../voxloom/node_modules/qrcode/lib/core/error-correction-code.js
var require_error_correction_code = __commonJS(function(exports) {
  var ECLevel = require_error_correction_level();
  var EC_BLOCKS_TABLE = [
    1,
    1,
    1,
    1,
    1,
    1,
    1,
    1,
    1,
    1,
    2,
    2,
    1,
    2,
    2,
    4,
    1,
    2,
    4,
    4,
    2,
    4,
    4,
    4,
    2,
    4,
    6,
    5,
    2,
    4,
    6,
    6,
    2,
    5,
    8,
    8,
    4,
    5,
    8,
    8,
    4,
    5,
    8,
    11,
    4,
    8,
    10,
    11,
    4,
    9,
    12,
    16,
    4,
    9,
    16,
    16,
    6,
    10,
    12,
    18,
    6,
    10,
    17,
    16,
    6,
    11,
    16,
    19,
    6,
    13,
    18,
    21,
    7,
    14,
    21,
    25,
    8,
    16,
    20,
    25,
    8,
    17,
    23,
    25,
    9,
    17,
    23,
    34,
    9,
    18,
    25,
    30,
    10,
    20,
    27,
    32,
    12,
    21,
    29,
    35,
    12,
    23,
    34,
    37,
    12,
    25,
    34,
    40,
    13,
    26,
    35,
    42,
    14,
    28,
    38,
    45,
    15,
    29,
    40,
    48,
    16,
    31,
    43,
    51,
    17,
    33,
    45,
    54,
    18,
    35,
    48,
    57,
    19,
    37,
    51,
    60,
    19,
    38,
    53,
    63,
    20,
    40,
    56,
    66,
    21,
    43,
    59,
    70,
    22,
    45,
    62,
    74,
    24,
    47,
    65,
    77,
    25,
    49,
    68,
    81
  ];
  var EC_CODEWORDS_TABLE = [
    7,
    10,
    13,
    17,
    10,
    16,
    22,
    28,
    15,
    26,
    36,
    44,
    20,
    36,
    52,
    64,
    26,
    48,
    72,
    88,
    36,
    64,
    96,
    112,
    40,
    72,
    108,
    130,
    48,
    88,
    132,
    156,
    60,
    110,
    160,
    192,
    72,
    130,
    192,
    224,
    80,
    150,
    224,
    264,
    96,
    176,
    260,
    308,
    104,
    198,
    288,
    352,
    120,
    216,
    320,
    384,
    132,
    240,
    360,
    432,
    144,
    280,
    408,
    480,
    168,
    308,
    448,
    532,
    180,
    338,
    504,
    588,
    196,
    364,
    546,
    650,
    224,
    416,
    600,
    700,
    224,
    442,
    644,
    750,
    252,
    476,
    690,
    816,
    270,
    504,
    750,
    900,
    300,
    560,
    810,
    960,
    312,
    588,
    870,
    1050,
    336,
    644,
    952,
    1110,
    360,
    700,
    1020,
    1200,
    390,
    728,
    1050,
    1260,
    420,
    784,
    1140,
    1350,
    450,
    812,
    1200,
    1440,
    480,
    868,
    1290,
    1530,
    510,
    924,
    1350,
    1620,
    540,
    980,
    1440,
    1710,
    570,
    1036,
    1530,
    1800,
    570,
    1064,
    1590,
    1890,
    600,
    1120,
    1680,
    1980,
    630,
    1204,
    1770,
    2100,
    660,
    1260,
    1860,
    2220,
    720,
    1316,
    1950,
    2310,
    750,
    1372,
    2040,
    2430
  ];
  exports.getBlocksCount = function getBlocksCount(version, errorCorrectionLevel) {
    switch (errorCorrectionLevel) {
      case ECLevel.L:
        return EC_BLOCKS_TABLE[(version - 1) * 4 + 0];
      case ECLevel.M:
        return EC_BLOCKS_TABLE[(version - 1) * 4 + 1];
      case ECLevel.Q:
        return EC_BLOCKS_TABLE[(version - 1) * 4 + 2];
      case ECLevel.H:
        return EC_BLOCKS_TABLE[(version - 1) * 4 + 3];
      default:
        return;
    }
  };
  exports.getTotalCodewordsCount = function getTotalCodewordsCount(version, errorCorrectionLevel) {
    switch (errorCorrectionLevel) {
      case ECLevel.L:
        return EC_CODEWORDS_TABLE[(version - 1) * 4 + 0];
      case ECLevel.M:
        return EC_CODEWORDS_TABLE[(version - 1) * 4 + 1];
      case ECLevel.Q:
        return EC_CODEWORDS_TABLE[(version - 1) * 4 + 2];
      case ECLevel.H:
        return EC_CODEWORDS_TABLE[(version - 1) * 4 + 3];
      default:
        return;
    }
  };
});

// ../voxloom/node_modules/qrcode/lib/core/galois-field.js
var require_galois_field = __commonJS(function(exports) {
  var EXP_TABLE = new Uint8Array(512);
  var LOG_TABLE = new Uint8Array(256);
  (function initTables() {
    let x = 1;
    for (let i = 0;i < 255; i++) {
      EXP_TABLE[i] = x;
      LOG_TABLE[x] = i;
      x <<= 1;
      if (x & 256) {
        x ^= 285;
      }
    }
    for (let i = 255;i < 512; i++) {
      EXP_TABLE[i] = EXP_TABLE[i - 255];
    }
  })();
  exports.log = function log(n) {
    if (n < 1)
      throw new Error("log(" + n + ")");
    return LOG_TABLE[n];
  };
  exports.exp = function exp(n) {
    return EXP_TABLE[n];
  };
  exports.mul = function mul(x, y) {
    if (x === 0 || y === 0)
      return 0;
    return EXP_TABLE[LOG_TABLE[x] + LOG_TABLE[y]];
  };
});

// ../voxloom/node_modules/qrcode/lib/core/polynomial.js
var require_polynomial = __commonJS(function(exports) {
  var GF = require_galois_field();
  exports.mul = function mul2(p1, p2) {
    const coeff = new Uint8Array(p1.length + p2.length - 1);
    for (let i = 0;i < p1.length; i++) {
      for (let j = 0;j < p2.length; j++) {
        coeff[i + j] ^= GF.mul(p1[i], p2[j]);
      }
    }
    return coeff;
  };
  exports.mod = function mod(divident, divisor) {
    let result = new Uint8Array(divident);
    while (result.length - divisor.length >= 0) {
      const coeff = result[0];
      for (let i = 0;i < divisor.length; i++) {
        result[i] ^= GF.mul(divisor[i], coeff);
      }
      let offset = 0;
      while (offset < result.length && result[offset] === 0)
        offset++;
      result = result.slice(offset);
    }
    return result;
  };
  exports.generateECPolynomial = function generateECPolynomial(degree) {
    let poly = new Uint8Array([1]);
    for (let i = 0;i < degree; i++) {
      poly = exports.mul(poly, new Uint8Array([1, GF.exp(i)]));
    }
    return poly;
  };
});

// ../voxloom/node_modules/qrcode/lib/core/reed-solomon-encoder.js
var require_reed_solomon_encoder = __commonJS(function(exports, module) {
  var Polynomial = require_polynomial();
  function ReedSolomonEncoder(degree) {
    this.genPoly = undefined;
    this.degree = degree;
    if (this.degree)
      this.initialize(this.degree);
  }
  ReedSolomonEncoder.prototype.initialize = function initialize(degree) {
    this.degree = degree;
    this.genPoly = Polynomial.generateECPolynomial(this.degree);
  };
  ReedSolomonEncoder.prototype.encode = function encode(data) {
    if (!this.genPoly) {
      throw new Error("Encoder not initialized");
    }
    const paddedData = new Uint8Array(data.length + this.degree);
    paddedData.set(data);
    const remainder = Polynomial.mod(paddedData, this.genPoly);
    const start = this.degree - remainder.length;
    if (start > 0) {
      const buff = new Uint8Array(this.degree);
      buff.set(remainder, start);
      return buff;
    }
    return remainder;
  };
  module.exports = ReedSolomonEncoder;
});

// ../voxloom/node_modules/qrcode/lib/core/version-check.js
var require_version_check = __commonJS(function(exports) {
  exports.isValid = function isValid(version) {
    return !isNaN(version) && version >= 1 && version <= 40;
  };
});

// ../voxloom/node_modules/qrcode/lib/core/regex.js
var require_regex = __commonJS(function(exports) {
  var numeric = "[0-9]+";
  var alphanumeric = "[A-Z $%*+\\-./:]+";
  var kanji = "(?:[u3000-u303F]|[u3040-u309F]|[u30A0-u30FF]|" + "[uFF00-uFFEF]|[u4E00-u9FAF]|[u2605-u2606]|[u2190-u2195]|u203B|" + "[u2010u2015u2018u2019u2025u2026u201Cu201Du2225u2260]|" + "[u0391-u0451]|[u00A7u00A8u00B1u00B4u00D7u00F7])+";
  kanji = kanji.replace(/u/g, "\\u");
  var byte = "(?:(?![A-Z0-9 $%*+\\-./:]|" + kanji + `)(?:.|[\r
]))+`;
  exports.KANJI = new RegExp(kanji, "g");
  exports.BYTE_KANJI = new RegExp("[^A-Z0-9 $%*+\\-./:]+", "g");
  exports.BYTE = new RegExp(byte, "g");
  exports.NUMERIC = new RegExp(numeric, "g");
  exports.ALPHANUMERIC = new RegExp(alphanumeric, "g");
  var TEST_KANJI = new RegExp("^" + kanji + "$");
  var TEST_NUMERIC = new RegExp("^" + numeric + "$");
  var TEST_ALPHANUMERIC = new RegExp("^[A-Z0-9 $%*+\\-./:]+$");
  exports.testKanji = function testKanji(str) {
    return TEST_KANJI.test(str);
  };
  exports.testNumeric = function testNumeric(str) {
    return TEST_NUMERIC.test(str);
  };
  exports.testAlphanumeric = function testAlphanumeric(str) {
    return TEST_ALPHANUMERIC.test(str);
  };
});

// ../voxloom/node_modules/qrcode/lib/core/mode.js
var require_mode = __commonJS(function(exports) {
  var VersionCheck = require_version_check();
  var Regex = require_regex();
  exports.NUMERIC = {
    id: "Numeric",
    bit: 1 << 0,
    ccBits: [10, 12, 14]
  };
  exports.ALPHANUMERIC = {
    id: "Alphanumeric",
    bit: 1 << 1,
    ccBits: [9, 11, 13]
  };
  exports.BYTE = {
    id: "Byte",
    bit: 1 << 2,
    ccBits: [8, 16, 16]
  };
  exports.KANJI = {
    id: "Kanji",
    bit: 1 << 3,
    ccBits: [8, 10, 12]
  };
  exports.MIXED = {
    bit: -1
  };
  exports.getCharCountIndicator = function getCharCountIndicator(mode, version) {
    if (!mode.ccBits)
      throw new Error("Invalid mode: " + mode);
    if (!VersionCheck.isValid(version)) {
      throw new Error("Invalid version: " + version);
    }
    if (version >= 1 && version < 10)
      return mode.ccBits[0];
    else if (version < 27)
      return mode.ccBits[1];
    return mode.ccBits[2];
  };
  exports.getBestModeForData = function getBestModeForData(dataStr) {
    if (Regex.testNumeric(dataStr))
      return exports.NUMERIC;
    else if (Regex.testAlphanumeric(dataStr))
      return exports.ALPHANUMERIC;
    else if (Regex.testKanji(dataStr))
      return exports.KANJI;
    else
      return exports.BYTE;
  };
  exports.toString = function toString(mode) {
    if (mode && mode.id)
      return mode.id;
    throw new Error("Invalid mode");
  };
  exports.isValid = function isValid(mode) {
    return mode && mode.bit && mode.ccBits;
  };
  function fromString(string) {
    if (typeof string !== "string") {
      throw new Error("Param is not a string");
    }
    const lcStr = string.toLowerCase();
    switch (lcStr) {
      case "numeric":
        return exports.NUMERIC;
      case "alphanumeric":
        return exports.ALPHANUMERIC;
      case "kanji":
        return exports.KANJI;
      case "byte":
        return exports.BYTE;
      default:
        throw new Error("Unknown mode: " + string);
    }
  }
  exports.from = function from(value, defaultValue) {
    if (exports.isValid(value)) {
      return value;
    }
    try {
      return fromString(value);
    } catch (e) {
      return defaultValue;
    }
  };
});

// ../voxloom/node_modules/qrcode/lib/core/version.js
var require_version = __commonJS(function(exports) {
  var Utils = require_utils();
  var ECCode = require_error_correction_code();
  var ECLevel = require_error_correction_level();
  var Mode = require_mode();
  var VersionCheck = require_version_check();
  var G18 = 1 << 12 | 1 << 11 | 1 << 10 | 1 << 9 | 1 << 8 | 1 << 5 | 1 << 2 | 1 << 0;
  var G18_BCH = Utils.getBCHDigit(G18);
  function getBestVersionForDataLength(mode, length, errorCorrectionLevel) {
    for (let currentVersion = 1;currentVersion <= 40; currentVersion++) {
      if (length <= exports.getCapacity(currentVersion, errorCorrectionLevel, mode)) {
        return currentVersion;
      }
    }
    return;
  }
  function getReservedBitsCount(mode, version) {
    return Mode.getCharCountIndicator(mode, version) + 4;
  }
  function getTotalBitsFromDataArray(segments, version) {
    let totalBits = 0;
    segments.forEach(function(data) {
      const reservedBits = getReservedBitsCount(data.mode, version);
      totalBits += reservedBits + data.getBitsLength();
    });
    return totalBits;
  }
  function getBestVersionForMixedData(segments, errorCorrectionLevel) {
    for (let currentVersion = 1;currentVersion <= 40; currentVersion++) {
      const length = getTotalBitsFromDataArray(segments, currentVersion);
      if (length <= exports.getCapacity(currentVersion, errorCorrectionLevel, Mode.MIXED)) {
        return currentVersion;
      }
    }
    return;
  }
  exports.from = function from(value, defaultValue) {
    if (VersionCheck.isValid(value)) {
      return parseInt(value, 10);
    }
    return defaultValue;
  };
  exports.getCapacity = function getCapacity(version, errorCorrectionLevel, mode) {
    if (!VersionCheck.isValid(version)) {
      throw new Error("Invalid QR Code version");
    }
    if (typeof mode === "undefined")
      mode = Mode.BYTE;
    const totalCodewords = Utils.getSymbolTotalCodewords(version);
    const ecTotalCodewords = ECCode.getTotalCodewordsCount(version, errorCorrectionLevel);
    const dataTotalCodewordsBits = (totalCodewords - ecTotalCodewords) * 8;
    if (mode === Mode.MIXED)
      return dataTotalCodewordsBits;
    const usableBits = dataTotalCodewordsBits - getReservedBitsCount(mode, version);
    switch (mode) {
      case Mode.NUMERIC:
        return Math.floor(usableBits / 10 * 3);
      case Mode.ALPHANUMERIC:
        return Math.floor(usableBits / 11 * 2);
      case Mode.KANJI:
        return Math.floor(usableBits / 13);
      case Mode.BYTE:
      default:
        return Math.floor(usableBits / 8);
    }
  };
  exports.getBestVersionForData = function getBestVersionForData(data, errorCorrectionLevel) {
    let seg;
    const ecl = ECLevel.from(errorCorrectionLevel, ECLevel.M);
    if (Array.isArray(data)) {
      if (data.length > 1) {
        return getBestVersionForMixedData(data, ecl);
      }
      if (data.length === 0) {
        return 1;
      }
      seg = data[0];
    } else {
      seg = data;
    }
    return getBestVersionForDataLength(seg.mode, seg.getLength(), ecl);
  };
  exports.getEncodedBits = function getEncodedBits(version) {
    if (!VersionCheck.isValid(version) || version < 7) {
      throw new Error("Invalid QR Code version");
    }
    let d = version << 12;
    while (Utils.getBCHDigit(d) - G18_BCH >= 0) {
      d ^= G18 << Utils.getBCHDigit(d) - G18_BCH;
    }
    return version << 12 | d;
  };
});

// ../voxloom/node_modules/qrcode/lib/core/format-info.js
var require_format_info = __commonJS(function(exports) {
  var Utils = require_utils();
  var G15 = 1 << 10 | 1 << 8 | 1 << 5 | 1 << 4 | 1 << 2 | 1 << 1 | 1 << 0;
  var G15_MASK = 1 << 14 | 1 << 12 | 1 << 10 | 1 << 4 | 1 << 1;
  var G15_BCH = Utils.getBCHDigit(G15);
  exports.getEncodedBits = function getEncodedBits(errorCorrectionLevel, mask) {
    const data = errorCorrectionLevel.bit << 3 | mask;
    let d = data << 10;
    while (Utils.getBCHDigit(d) - G15_BCH >= 0) {
      d ^= G15 << Utils.getBCHDigit(d) - G15_BCH;
    }
    return (data << 10 | d) ^ G15_MASK;
  };
});

// ../voxloom/node_modules/qrcode/lib/core/numeric-data.js
var require_numeric_data = __commonJS(function(exports, module) {
  var Mode = require_mode();
  function NumericData(data) {
    this.mode = Mode.NUMERIC;
    this.data = data.toString();
  }
  NumericData.getBitsLength = function getBitsLength(length) {
    return 10 * Math.floor(length / 3) + (length % 3 ? length % 3 * 3 + 1 : 0);
  };
  NumericData.prototype.getLength = function getLength() {
    return this.data.length;
  };
  NumericData.prototype.getBitsLength = function getBitsLength() {
    return NumericData.getBitsLength(this.data.length);
  };
  NumericData.prototype.write = function write(bitBuffer) {
    let i, group, value;
    for (i = 0;i + 3 <= this.data.length; i += 3) {
      group = this.data.substr(i, 3);
      value = parseInt(group, 10);
      bitBuffer.put(value, 10);
    }
    const remainingNum = this.data.length - i;
    if (remainingNum > 0) {
      group = this.data.substr(i);
      value = parseInt(group, 10);
      bitBuffer.put(value, remainingNum * 3 + 1);
    }
  };
  module.exports = NumericData;
});

// ../voxloom/node_modules/qrcode/lib/core/alphanumeric-data.js
var require_alphanumeric_data = __commonJS(function(exports, module) {
  var Mode = require_mode();
  var ALPHA_NUM_CHARS = [
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    "A",
    "B",
    "C",
    "D",
    "E",
    "F",
    "G",
    "H",
    "I",
    "J",
    "K",
    "L",
    "M",
    "N",
    "O",
    "P",
    "Q",
    "R",
    "S",
    "T",
    "U",
    "V",
    "W",
    "X",
    "Y",
    "Z",
    " ",
    "$",
    "%",
    "*",
    "+",
    "-",
    ".",
    "/",
    ":"
  ];
  function AlphanumericData(data) {
    this.mode = Mode.ALPHANUMERIC;
    this.data = data;
  }
  AlphanumericData.getBitsLength = function getBitsLength(length) {
    return 11 * Math.floor(length / 2) + 6 * (length % 2);
  };
  AlphanumericData.prototype.getLength = function getLength() {
    return this.data.length;
  };
  AlphanumericData.prototype.getBitsLength = function getBitsLength() {
    return AlphanumericData.getBitsLength(this.data.length);
  };
  AlphanumericData.prototype.write = function write(bitBuffer) {
    let i;
    for (i = 0;i + 2 <= this.data.length; i += 2) {
      let value = ALPHA_NUM_CHARS.indexOf(this.data[i]) * 45;
      value += ALPHA_NUM_CHARS.indexOf(this.data[i + 1]);
      bitBuffer.put(value, 11);
    }
    if (this.data.length % 2) {
      bitBuffer.put(ALPHA_NUM_CHARS.indexOf(this.data[i]), 6);
    }
  };
  module.exports = AlphanumericData;
});

// ../voxloom/node_modules/qrcode/lib/core/byte-data.js
var require_byte_data = __commonJS(function(exports, module) {
  var Mode = require_mode();
  function ByteData(data) {
    this.mode = Mode.BYTE;
    if (typeof data === "string") {
      this.data = new TextEncoder().encode(data);
    } else {
      this.data = new Uint8Array(data);
    }
  }
  ByteData.getBitsLength = function getBitsLength(length) {
    return length * 8;
  };
  ByteData.prototype.getLength = function getLength() {
    return this.data.length;
  };
  ByteData.prototype.getBitsLength = function getBitsLength() {
    return ByteData.getBitsLength(this.data.length);
  };
  ByteData.prototype.write = function(bitBuffer) {
    for (let i = 0, l = this.data.length;i < l; i++) {
      bitBuffer.put(this.data[i], 8);
    }
  };
  module.exports = ByteData;
});

// ../voxloom/node_modules/qrcode/lib/core/kanji-data.js
var require_kanji_data = __commonJS(function(exports, module) {
  var Mode = require_mode();
  var Utils = require_utils();
  function KanjiData(data) {
    this.mode = Mode.KANJI;
    this.data = data;
  }
  KanjiData.getBitsLength = function getBitsLength(length) {
    return length * 13;
  };
  KanjiData.prototype.getLength = function getLength() {
    return this.data.length;
  };
  KanjiData.prototype.getBitsLength = function getBitsLength() {
    return KanjiData.getBitsLength(this.data.length);
  };
  KanjiData.prototype.write = function(bitBuffer) {
    let i;
    for (i = 0;i < this.data.length; i++) {
      let value = Utils.toSJIS(this.data[i]);
      if (value >= 33088 && value <= 40956) {
        value -= 33088;
      } else if (value >= 57408 && value <= 60351) {
        value -= 49472;
      } else {
        throw new Error("Invalid SJIS character: " + this.data[i] + `
` + "Make sure your charset is UTF-8");
      }
      value = (value >>> 8 & 255) * 192 + (value & 255);
      bitBuffer.put(value, 13);
    }
  };
  module.exports = KanjiData;
});

// ../voxloom/node_modules/dijkstrajs/dijkstra.js
var require_dijkstra = __commonJS(function(exports, module) {
  var dijkstra = {
    single_source_shortest_paths: function(graph, s, d) {
      var predecessors = {};
      var costs = {};
      costs[s] = 0;
      var open = dijkstra.PriorityQueue.make();
      open.push(s, 0);
      var closest, u, v, cost_of_s_to_u, adjacent_nodes, cost_of_e, cost_of_s_to_u_plus_cost_of_e, cost_of_s_to_v, first_visit;
      while (!open.empty()) {
        closest = open.pop();
        u = closest.value;
        cost_of_s_to_u = closest.cost;
        adjacent_nodes = graph[u] || {};
        for (v in adjacent_nodes) {
          if (adjacent_nodes.hasOwnProperty(v)) {
            cost_of_e = adjacent_nodes[v];
            cost_of_s_to_u_plus_cost_of_e = cost_of_s_to_u + cost_of_e;
            cost_of_s_to_v = costs[v];
            first_visit = typeof costs[v] === "undefined";
            if (first_visit || cost_of_s_to_v > cost_of_s_to_u_plus_cost_of_e) {
              costs[v] = cost_of_s_to_u_plus_cost_of_e;
              open.push(v, cost_of_s_to_u_plus_cost_of_e);
              predecessors[v] = u;
            }
          }
        }
      }
      if (typeof d !== "undefined" && typeof costs[d] === "undefined") {
        var msg = ["Could not find a path from ", s, " to ", d, "."].join("");
        throw new Error(msg);
      }
      return predecessors;
    },
    extract_shortest_path_from_predecessor_list: function(predecessors, d) {
      var nodes = [];
      var u = d;
      var predecessor;
      while (u) {
        nodes.push(u);
        predecessor = predecessors[u];
        u = predecessors[u];
      }
      nodes.reverse();
      return nodes;
    },
    find_path: function(graph, s, d) {
      var predecessors = dijkstra.single_source_shortest_paths(graph, s, d);
      return dijkstra.extract_shortest_path_from_predecessor_list(predecessors, d);
    },
    PriorityQueue: {
      make: function(opts) {
        var T = dijkstra.PriorityQueue, t = {}, key;
        opts = opts || {};
        for (key in T) {
          if (T.hasOwnProperty(key)) {
            t[key] = T[key];
          }
        }
        t.queue = [];
        t.sorter = opts.sorter || T.default_sorter;
        return t;
      },
      default_sorter: function(a, b) {
        return a.cost - b.cost;
      },
      push: function(value, cost) {
        var item = { value, cost };
        this.queue.push(item);
        this.queue.sort(this.sorter);
      },
      pop: function() {
        return this.queue.shift();
      },
      empty: function() {
        return this.queue.length === 0;
      }
    }
  };
  if (typeof module !== "undefined") {
    module.exports = dijkstra;
  }
});

// ../voxloom/node_modules/qrcode/lib/core/segments.js
var require_segments = __commonJS(function(exports) {
  var Mode = require_mode();
  var NumericData = require_numeric_data();
  var AlphanumericData = require_alphanumeric_data();
  var ByteData = require_byte_data();
  var KanjiData = require_kanji_data();
  var Regex = require_regex();
  var Utils = require_utils();
  var dijkstra = require_dijkstra();
  function getStringByteLength(str) {
    return unescape(encodeURIComponent(str)).length;
  }
  function getSegments(regex, mode, str) {
    const segments = [];
    let result;
    while ((result = regex.exec(str)) !== null) {
      segments.push({
        data: result[0],
        index: result.index,
        mode,
        length: result[0].length
      });
    }
    return segments;
  }
  function getSegmentsFromString(dataStr) {
    const numSegs = getSegments(Regex.NUMERIC, Mode.NUMERIC, dataStr);
    const alphaNumSegs = getSegments(Regex.ALPHANUMERIC, Mode.ALPHANUMERIC, dataStr);
    let byteSegs;
    let kanjiSegs;
    if (Utils.isKanjiModeEnabled()) {
      byteSegs = getSegments(Regex.BYTE, Mode.BYTE, dataStr);
      kanjiSegs = getSegments(Regex.KANJI, Mode.KANJI, dataStr);
    } else {
      byteSegs = getSegments(Regex.BYTE_KANJI, Mode.BYTE, dataStr);
      kanjiSegs = [];
    }
    const segs = numSegs.concat(alphaNumSegs, byteSegs, kanjiSegs);
    return segs.sort(function(s1, s2) {
      return s1.index - s2.index;
    }).map(function(obj) {
      return {
        data: obj.data,
        mode: obj.mode,
        length: obj.length
      };
    });
  }
  function getSegmentBitsLength(length, mode) {
    switch (mode) {
      case Mode.NUMERIC:
        return NumericData.getBitsLength(length);
      case Mode.ALPHANUMERIC:
        return AlphanumericData.getBitsLength(length);
      case Mode.KANJI:
        return KanjiData.getBitsLength(length);
      case Mode.BYTE:
        return ByteData.getBitsLength(length);
    }
  }
  function mergeSegments(segs) {
    return segs.reduce(function(acc, curr) {
      const prevSeg = acc.length - 1 >= 0 ? acc[acc.length - 1] : null;
      if (prevSeg && prevSeg.mode === curr.mode) {
        acc[acc.length - 1].data += curr.data;
        return acc;
      }
      acc.push(curr);
      return acc;
    }, []);
  }
  function buildNodes(segs) {
    const nodes = [];
    for (let i = 0;i < segs.length; i++) {
      const seg = segs[i];
      switch (seg.mode) {
        case Mode.NUMERIC:
          nodes.push([
            seg,
            { data: seg.data, mode: Mode.ALPHANUMERIC, length: seg.length },
            { data: seg.data, mode: Mode.BYTE, length: seg.length }
          ]);
          break;
        case Mode.ALPHANUMERIC:
          nodes.push([
            seg,
            { data: seg.data, mode: Mode.BYTE, length: seg.length }
          ]);
          break;
        case Mode.KANJI:
          nodes.push([
            seg,
            { data: seg.data, mode: Mode.BYTE, length: getStringByteLength(seg.data) }
          ]);
          break;
        case Mode.BYTE:
          nodes.push([
            { data: seg.data, mode: Mode.BYTE, length: getStringByteLength(seg.data) }
          ]);
      }
    }
    return nodes;
  }
  function buildGraph(nodes, version) {
    const table = {};
    const graph = { start: {} };
    let prevNodeIds = ["start"];
    for (let i = 0;i < nodes.length; i++) {
      const nodeGroup = nodes[i];
      const currentNodeIds = [];
      for (let j = 0;j < nodeGroup.length; j++) {
        const node = nodeGroup[j];
        const key = "" + i + j;
        currentNodeIds.push(key);
        table[key] = { node, lastCount: 0 };
        graph[key] = {};
        for (let n = 0;n < prevNodeIds.length; n++) {
          const prevNodeId = prevNodeIds[n];
          if (table[prevNodeId] && table[prevNodeId].node.mode === node.mode) {
            graph[prevNodeId][key] = getSegmentBitsLength(table[prevNodeId].lastCount + node.length, node.mode) - getSegmentBitsLength(table[prevNodeId].lastCount, node.mode);
            table[prevNodeId].lastCount += node.length;
          } else {
            if (table[prevNodeId])
              table[prevNodeId].lastCount = node.length;
            graph[prevNodeId][key] = getSegmentBitsLength(node.length, node.mode) + 4 + Mode.getCharCountIndicator(node.mode, version);
          }
        }
      }
      prevNodeIds = currentNodeIds;
    }
    for (let n = 0;n < prevNodeIds.length; n++) {
      graph[prevNodeIds[n]].end = 0;
    }
    return { map: graph, table };
  }
  function buildSingleSegment(data, modesHint) {
    let mode;
    const bestMode = Mode.getBestModeForData(data);
    mode = Mode.from(modesHint, bestMode);
    if (mode !== Mode.BYTE && mode.bit < bestMode.bit) {
      throw new Error('"' + data + '"' + " cannot be encoded with mode " + Mode.toString(mode) + `.
 Suggested mode is: ` + Mode.toString(bestMode));
    }
    if (mode === Mode.KANJI && !Utils.isKanjiModeEnabled()) {
      mode = Mode.BYTE;
    }
    switch (mode) {
      case Mode.NUMERIC:
        return new NumericData(data);
      case Mode.ALPHANUMERIC:
        return new AlphanumericData(data);
      case Mode.KANJI:
        return new KanjiData(data);
      case Mode.BYTE:
        return new ByteData(data);
    }
  }
  exports.fromArray = function fromArray(array) {
    return array.reduce(function(acc, seg) {
      if (typeof seg === "string") {
        acc.push(buildSingleSegment(seg, null));
      } else if (seg.data) {
        acc.push(buildSingleSegment(seg.data, seg.mode));
      }
      return acc;
    }, []);
  };
  exports.fromString = function fromString(data, version) {
    const segs = getSegmentsFromString(data, Utils.isKanjiModeEnabled());
    const nodes = buildNodes(segs);
    const graph = buildGraph(nodes, version);
    const path = dijkstra.find_path(graph.map, "start", "end");
    const optimizedSegs = [];
    for (let i = 1;i < path.length - 1; i++) {
      optimizedSegs.push(graph.table[path[i]].node);
    }
    return exports.fromArray(mergeSegments(optimizedSegs));
  };
  exports.rawSplit = function rawSplit(data) {
    return exports.fromArray(getSegmentsFromString(data, Utils.isKanjiModeEnabled()));
  };
});

// ../voxloom/node_modules/qrcode/lib/core/qrcode.js
var require_qrcode = __commonJS(function(exports) {
  var Utils = require_utils();
  var ECLevel = require_error_correction_level();
  var BitBuffer = require_bit_buffer();
  var BitMatrix = require_bit_matrix();
  var AlignmentPattern = require_alignment_pattern();
  var FinderPattern = require_finder_pattern();
  var MaskPattern = require_mask_pattern();
  var ECCode = require_error_correction_code();
  var ReedSolomonEncoder = require_reed_solomon_encoder();
  var Version = require_version();
  var FormatInfo = require_format_info();
  var Mode = require_mode();
  var Segments = require_segments();
  function setupFinderPattern(matrix, version) {
    const size = matrix.size;
    const pos = FinderPattern.getPositions(version);
    for (let i = 0;i < pos.length; i++) {
      const row = pos[i][0];
      const col = pos[i][1];
      for (let r = -1;r <= 7; r++) {
        if (row + r <= -1 || size <= row + r)
          continue;
        for (let c = -1;c <= 7; c++) {
          if (col + c <= -1 || size <= col + c)
            continue;
          if (r >= 0 && r <= 6 && (c === 0 || c === 6) || c >= 0 && c <= 6 && (r === 0 || r === 6) || r >= 2 && r <= 4 && c >= 2 && c <= 4) {
            matrix.set(row + r, col + c, true, true);
          } else {
            matrix.set(row + r, col + c, false, true);
          }
        }
      }
    }
  }
  function setupTimingPattern(matrix) {
    const size = matrix.size;
    for (let r = 8;r < size - 8; r++) {
      const value = r % 2 === 0;
      matrix.set(r, 6, value, true);
      matrix.set(6, r, value, true);
    }
  }
  function setupAlignmentPattern(matrix, version) {
    const pos = AlignmentPattern.getPositions(version);
    for (let i = 0;i < pos.length; i++) {
      const row = pos[i][0];
      const col = pos[i][1];
      for (let r = -2;r <= 2; r++) {
        for (let c = -2;c <= 2; c++) {
          if (r === -2 || r === 2 || c === -2 || c === 2 || r === 0 && c === 0) {
            matrix.set(row + r, col + c, true, true);
          } else {
            matrix.set(row + r, col + c, false, true);
          }
        }
      }
    }
  }
  function setupVersionInfo(matrix, version) {
    const size = matrix.size;
    const bits = Version.getEncodedBits(version);
    let row, col, mod;
    for (let i = 0;i < 18; i++) {
      row = Math.floor(i / 3);
      col = i % 3 + size - 8 - 3;
      mod = (bits >> i & 1) === 1;
      matrix.set(row, col, mod, true);
      matrix.set(col, row, mod, true);
    }
  }
  function setupFormatInfo(matrix, errorCorrectionLevel, maskPattern) {
    const size = matrix.size;
    const bits = FormatInfo.getEncodedBits(errorCorrectionLevel, maskPattern);
    let i, mod;
    for (i = 0;i < 15; i++) {
      mod = (bits >> i & 1) === 1;
      if (i < 6) {
        matrix.set(i, 8, mod, true);
      } else if (i < 8) {
        matrix.set(i + 1, 8, mod, true);
      } else {
        matrix.set(size - 15 + i, 8, mod, true);
      }
      if (i < 8) {
        matrix.set(8, size - i - 1, mod, true);
      } else if (i < 9) {
        matrix.set(8, 15 - i - 1 + 1, mod, true);
      } else {
        matrix.set(8, 15 - i - 1, mod, true);
      }
    }
    matrix.set(size - 8, 8, 1, true);
  }
  function setupData(matrix, data) {
    const size = matrix.size;
    let inc = -1;
    let row = size - 1;
    let bitIndex = 7;
    let byteIndex = 0;
    for (let col = size - 1;col > 0; col -= 2) {
      if (col === 6)
        col--;
      while (true) {
        for (let c = 0;c < 2; c++) {
          if (!matrix.isReserved(row, col - c)) {
            let dark = false;
            if (byteIndex < data.length) {
              dark = (data[byteIndex] >>> bitIndex & 1) === 1;
            }
            matrix.set(row, col - c, dark);
            bitIndex--;
            if (bitIndex === -1) {
              byteIndex++;
              bitIndex = 7;
            }
          }
        }
        row += inc;
        if (row < 0 || size <= row) {
          row -= inc;
          inc = -inc;
          break;
        }
      }
    }
  }
  function createData(version, errorCorrectionLevel, segments) {
    const buffer = new BitBuffer;
    segments.forEach(function(data) {
      buffer.put(data.mode.bit, 4);
      buffer.put(data.getLength(), Mode.getCharCountIndicator(data.mode, version));
      data.write(buffer);
    });
    const totalCodewords = Utils.getSymbolTotalCodewords(version);
    const ecTotalCodewords = ECCode.getTotalCodewordsCount(version, errorCorrectionLevel);
    const dataTotalCodewordsBits = (totalCodewords - ecTotalCodewords) * 8;
    if (buffer.getLengthInBits() + 4 <= dataTotalCodewordsBits) {
      buffer.put(0, 4);
    }
    while (buffer.getLengthInBits() % 8 !== 0) {
      buffer.putBit(0);
    }
    const remainingByte = (dataTotalCodewordsBits - buffer.getLengthInBits()) / 8;
    for (let i = 0;i < remainingByte; i++) {
      buffer.put(i % 2 ? 17 : 236, 8);
    }
    return createCodewords(buffer, version, errorCorrectionLevel);
  }
  function createCodewords(bitBuffer, version, errorCorrectionLevel) {
    const totalCodewords = Utils.getSymbolTotalCodewords(version);
    const ecTotalCodewords = ECCode.getTotalCodewordsCount(version, errorCorrectionLevel);
    const dataTotalCodewords = totalCodewords - ecTotalCodewords;
    const ecTotalBlocks = ECCode.getBlocksCount(version, errorCorrectionLevel);
    const blocksInGroup2 = totalCodewords % ecTotalBlocks;
    const blocksInGroup1 = ecTotalBlocks - blocksInGroup2;
    const totalCodewordsInGroup1 = Math.floor(totalCodewords / ecTotalBlocks);
    const dataCodewordsInGroup1 = Math.floor(dataTotalCodewords / ecTotalBlocks);
    const dataCodewordsInGroup2 = dataCodewordsInGroup1 + 1;
    const ecCount = totalCodewordsInGroup1 - dataCodewordsInGroup1;
    const rs = new ReedSolomonEncoder(ecCount);
    let offset = 0;
    const dcData = new Array(ecTotalBlocks);
    const ecData = new Array(ecTotalBlocks);
    let maxDataSize = 0;
    const buffer = new Uint8Array(bitBuffer.buffer);
    for (let b = 0;b < ecTotalBlocks; b++) {
      const dataSize = b < blocksInGroup1 ? dataCodewordsInGroup1 : dataCodewordsInGroup2;
      dcData[b] = buffer.slice(offset, offset + dataSize);
      ecData[b] = rs.encode(dcData[b]);
      offset += dataSize;
      maxDataSize = Math.max(maxDataSize, dataSize);
    }
    const data = new Uint8Array(totalCodewords);
    let index = 0;
    let i, r;
    for (i = 0;i < maxDataSize; i++) {
      for (r = 0;r < ecTotalBlocks; r++) {
        if (i < dcData[r].length) {
          data[index++] = dcData[r][i];
        }
      }
    }
    for (i = 0;i < ecCount; i++) {
      for (r = 0;r < ecTotalBlocks; r++) {
        data[index++] = ecData[r][i];
      }
    }
    return data;
  }
  function createSymbol(data, version, errorCorrectionLevel, maskPattern) {
    let segments;
    if (Array.isArray(data)) {
      segments = Segments.fromArray(data);
    } else if (typeof data === "string") {
      let estimatedVersion = version;
      if (!estimatedVersion) {
        const rawSegments = Segments.rawSplit(data);
        estimatedVersion = Version.getBestVersionForData(rawSegments, errorCorrectionLevel);
      }
      segments = Segments.fromString(data, estimatedVersion || 40);
    } else {
      throw new Error("Invalid data");
    }
    const bestVersion = Version.getBestVersionForData(segments, errorCorrectionLevel);
    if (!bestVersion) {
      throw new Error("The amount of data is too big to be stored in a QR Code");
    }
    if (!version) {
      version = bestVersion;
    } else if (version < bestVersion) {
      throw new Error(`
` + `The chosen QR Code version cannot contain this amount of data.
` + "Minimum version required to store current data is: " + bestVersion + `.
`);
    }
    const dataBits = createData(version, errorCorrectionLevel, segments);
    const moduleCount = Utils.getSymbolSize(version);
    const modules = new BitMatrix(moduleCount);
    setupFinderPattern(modules, version);
    setupTimingPattern(modules);
    setupAlignmentPattern(modules, version);
    setupFormatInfo(modules, errorCorrectionLevel, 0);
    if (version >= 7) {
      setupVersionInfo(modules, version);
    }
    setupData(modules, dataBits);
    if (isNaN(maskPattern)) {
      maskPattern = MaskPattern.getBestMask(modules, setupFormatInfo.bind(null, modules, errorCorrectionLevel));
    }
    MaskPattern.applyMask(maskPattern, modules);
    setupFormatInfo(modules, errorCorrectionLevel, maskPattern);
    return {
      modules,
      version,
      errorCorrectionLevel,
      maskPattern,
      segments
    };
  }
  exports.create = function create(data, options) {
    if (typeof data === "undefined" || data === "") {
      throw new Error("No input text");
    }
    let errorCorrectionLevel = ECLevel.M;
    let version;
    let mask;
    if (typeof options !== "undefined") {
      errorCorrectionLevel = ECLevel.from(options.errorCorrectionLevel, ECLevel.M);
      version = Version.from(options.version);
      mask = MaskPattern.from(options.maskPattern);
      if (options.toSJISFunc) {
        Utils.setToSJISFunction(options.toSJISFunc);
      }
    }
    return createSymbol(data, version, errorCorrectionLevel, mask);
  };
});

// ../voxloom/node_modules/pngjs/lib/chunkstream.js
var require_chunkstream = __commonJS(function(exports, module) {
  var util = __require("util");
  var Stream = __require("stream");
  var ChunkStream = module.exports = function() {
    Stream.call(this);
    this._buffers = [];
    this._buffered = 0;
    this._reads = [];
    this._paused = false;
    this._encoding = "utf8";
    this.writable = true;
  };
  util.inherits(ChunkStream, Stream);
  ChunkStream.prototype.read = function(length, callback) {
    this._reads.push({
      length: Math.abs(length),
      allowLess: length < 0,
      func: callback
    });
    process.nextTick(function() {
      this._process();
      if (this._paused && this._reads && this._reads.length > 0) {
        this._paused = false;
        this.emit("drain");
      }
    }.bind(this));
  };
  ChunkStream.prototype.write = function(data, encoding) {
    if (!this.writable) {
      this.emit("error", new Error("Stream not writable"));
      return false;
    }
    let dataBuffer;
    if (Buffer.isBuffer(data)) {
      dataBuffer = data;
    } else {
      dataBuffer = Buffer.from(data, encoding || this._encoding);
    }
    this._buffers.push(dataBuffer);
    this._buffered += dataBuffer.length;
    this._process();
    if (this._reads && this._reads.length === 0) {
      this._paused = true;
    }
    return this.writable && !this._paused;
  };
  ChunkStream.prototype.end = function(data, encoding) {
    if (data) {
      this.write(data, encoding);
    }
    this.writable = false;
    if (!this._buffers) {
      return;
    }
    if (this._buffers.length === 0) {
      this._end();
    } else {
      this._buffers.push(null);
      this._process();
    }
  };
  ChunkStream.prototype.destroySoon = ChunkStream.prototype.end;
  ChunkStream.prototype._end = function() {
    if (this._reads.length > 0) {
      this.emit("error", new Error("Unexpected end of input"));
    }
    this.destroy();
  };
  ChunkStream.prototype.destroy = function() {
    if (!this._buffers) {
      return;
    }
    this.writable = false;
    this._reads = null;
    this._buffers = null;
    this.emit("close");
  };
  ChunkStream.prototype._processReadAllowingLess = function(read) {
    this._reads.shift();
    let smallerBuf = this._buffers[0];
    if (smallerBuf.length > read.length) {
      this._buffered -= read.length;
      this._buffers[0] = smallerBuf.slice(read.length);
      read.func.call(this, smallerBuf.slice(0, read.length));
    } else {
      this._buffered -= smallerBuf.length;
      this._buffers.shift();
      read.func.call(this, smallerBuf);
    }
  };
  ChunkStream.prototype._processRead = function(read) {
    this._reads.shift();
    let pos = 0;
    let count = 0;
    let data = Buffer.alloc(read.length);
    while (pos < read.length) {
      let buf = this._buffers[count++];
      let len = Math.min(buf.length, read.length - pos);
      buf.copy(data, pos, 0, len);
      pos += len;
      if (len !== buf.length) {
        this._buffers[--count] = buf.slice(len);
      }
    }
    if (count > 0) {
      this._buffers.splice(0, count);
    }
    this._buffered -= read.length;
    read.func.call(this, data);
  };
  ChunkStream.prototype._process = function() {
    try {
      while (this._buffered > 0 && this._reads && this._reads.length > 0) {
        let read = this._reads[0];
        if (read.allowLess) {
          this._processReadAllowingLess(read);
        } else if (this._buffered >= read.length) {
          this._processRead(read);
        } else {
          break;
        }
      }
      if (this._buffers && !this.writable) {
        this._end();
      }
    } catch (ex) {
      this.emit("error", ex);
    }
  };
});

// ../voxloom/node_modules/pngjs/lib/interlace.js
var require_interlace = __commonJS(function(exports) {
  var imagePasses = [
    {
      x: [0],
      y: [0]
    },
    {
      x: [4],
      y: [0]
    },
    {
      x: [0, 4],
      y: [4]
    },
    {
      x: [2, 6],
      y: [0, 4]
    },
    {
      x: [0, 2, 4, 6],
      y: [2, 6]
    },
    {
      x: [1, 3, 5, 7],
      y: [0, 2, 4, 6]
    },
    {
      x: [0, 1, 2, 3, 4, 5, 6, 7],
      y: [1, 3, 5, 7]
    }
  ];
  exports.getImagePasses = function(width, height) {
    let images = [];
    let xLeftOver = width % 8;
    let yLeftOver = height % 8;
    let xRepeats = (width - xLeftOver) / 8;
    let yRepeats = (height - yLeftOver) / 8;
    for (let i = 0;i < imagePasses.length; i++) {
      let pass = imagePasses[i];
      let passWidth = xRepeats * pass.x.length;
      let passHeight = yRepeats * pass.y.length;
      for (let j = 0;j < pass.x.length; j++) {
        if (pass.x[j] < xLeftOver) {
          passWidth++;
        } else {
          break;
        }
      }
      for (let j = 0;j < pass.y.length; j++) {
        if (pass.y[j] < yLeftOver) {
          passHeight++;
        } else {
          break;
        }
      }
      if (passWidth > 0 && passHeight > 0) {
        images.push({ width: passWidth, height: passHeight, index: i });
      }
    }
    return images;
  };
  exports.getInterlaceIterator = function(width) {
    return function(x, y, pass) {
      let outerXLeftOver = x % imagePasses[pass].x.length;
      let outerX = (x - outerXLeftOver) / imagePasses[pass].x.length * 8 + imagePasses[pass].x[outerXLeftOver];
      let outerYLeftOver = y % imagePasses[pass].y.length;
      let outerY = (y - outerYLeftOver) / imagePasses[pass].y.length * 8 + imagePasses[pass].y[outerYLeftOver];
      return outerX * 4 + outerY * width * 4;
    };
  };
});

// ../voxloom/node_modules/pngjs/lib/paeth-predictor.js
var require_paeth_predictor = __commonJS(function(exports, module) {
  module.exports = function paethPredictor(left, above, upLeft) {
    let paeth = left + above - upLeft;
    let pLeft = Math.abs(paeth - left);
    let pAbove = Math.abs(paeth - above);
    let pUpLeft = Math.abs(paeth - upLeft);
    if (pLeft <= pAbove && pLeft <= pUpLeft) {
      return left;
    }
    if (pAbove <= pUpLeft) {
      return above;
    }
    return upLeft;
  };
});

// ../voxloom/node_modules/pngjs/lib/filter-parse.js
var require_filter_parse = __commonJS(function(exports, module) {
  var interlaceUtils = require_interlace();
  var paethPredictor = require_paeth_predictor();
  function getByteWidth(width, bpp, depth) {
    let byteWidth = width * bpp;
    if (depth !== 8) {
      byteWidth = Math.ceil(byteWidth / (8 / depth));
    }
    return byteWidth;
  }
  var Filter = module.exports = function(bitmapInfo, dependencies) {
    let width = bitmapInfo.width;
    let height = bitmapInfo.height;
    let interlace = bitmapInfo.interlace;
    let bpp = bitmapInfo.bpp;
    let depth = bitmapInfo.depth;
    this.read = dependencies.read;
    this.write = dependencies.write;
    this.complete = dependencies.complete;
    this._imageIndex = 0;
    this._images = [];
    if (interlace) {
      let passes = interlaceUtils.getImagePasses(width, height);
      for (let i = 0;i < passes.length; i++) {
        this._images.push({
          byteWidth: getByteWidth(passes[i].width, bpp, depth),
          height: passes[i].height,
          lineIndex: 0
        });
      }
    } else {
      this._images.push({
        byteWidth: getByteWidth(width, bpp, depth),
        height,
        lineIndex: 0
      });
    }
    if (depth === 8) {
      this._xComparison = bpp;
    } else if (depth === 16) {
      this._xComparison = bpp * 2;
    } else {
      this._xComparison = 1;
    }
  };
  Filter.prototype.start = function() {
    this.read(this._images[this._imageIndex].byteWidth + 1, this._reverseFilterLine.bind(this));
  };
  Filter.prototype._unFilterType1 = function(rawData, unfilteredLine, byteWidth) {
    let xComparison = this._xComparison;
    let xBiggerThan = xComparison - 1;
    for (let x = 0;x < byteWidth; x++) {
      let rawByte = rawData[1 + x];
      let f1Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
      unfilteredLine[x] = rawByte + f1Left;
    }
  };
  Filter.prototype._unFilterType2 = function(rawData, unfilteredLine, byteWidth) {
    let lastLine = this._lastLine;
    for (let x = 0;x < byteWidth; x++) {
      let rawByte = rawData[1 + x];
      let f2Up = lastLine ? lastLine[x] : 0;
      unfilteredLine[x] = rawByte + f2Up;
    }
  };
  Filter.prototype._unFilterType3 = function(rawData, unfilteredLine, byteWidth) {
    let xComparison = this._xComparison;
    let xBiggerThan = xComparison - 1;
    let lastLine = this._lastLine;
    for (let x = 0;x < byteWidth; x++) {
      let rawByte = rawData[1 + x];
      let f3Up = lastLine ? lastLine[x] : 0;
      let f3Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
      let f3Add = Math.floor((f3Left + f3Up) / 2);
      unfilteredLine[x] = rawByte + f3Add;
    }
  };
  Filter.prototype._unFilterType4 = function(rawData, unfilteredLine, byteWidth) {
    let xComparison = this._xComparison;
    let xBiggerThan = xComparison - 1;
    let lastLine = this._lastLine;
    for (let x = 0;x < byteWidth; x++) {
      let rawByte = rawData[1 + x];
      let f4Up = lastLine ? lastLine[x] : 0;
      let f4Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
      let f4UpLeft = x > xBiggerThan && lastLine ? lastLine[x - xComparison] : 0;
      let f4Add = paethPredictor(f4Left, f4Up, f4UpLeft);
      unfilteredLine[x] = rawByte + f4Add;
    }
  };
  Filter.prototype._reverseFilterLine = function(rawData) {
    let filter = rawData[0];
    let unfilteredLine;
    let currentImage = this._images[this._imageIndex];
    let byteWidth = currentImage.byteWidth;
    if (filter === 0) {
      unfilteredLine = rawData.slice(1, byteWidth + 1);
    } else {
      unfilteredLine = Buffer.alloc(byteWidth);
      switch (filter) {
        case 1:
          this._unFilterType1(rawData, unfilteredLine, byteWidth);
          break;
        case 2:
          this._unFilterType2(rawData, unfilteredLine, byteWidth);
          break;
        case 3:
          this._unFilterType3(rawData, unfilteredLine, byteWidth);
          break;
        case 4:
          this._unFilterType4(rawData, unfilteredLine, byteWidth);
          break;
        default:
          throw new Error("Unrecognised filter type - " + filter);
      }
    }
    this.write(unfilteredLine);
    currentImage.lineIndex++;
    if (currentImage.lineIndex >= currentImage.height) {
      this._lastLine = null;
      this._imageIndex++;
      currentImage = this._images[this._imageIndex];
    } else {
      this._lastLine = unfilteredLine;
    }
    if (currentImage) {
      this.read(currentImage.byteWidth + 1, this._reverseFilterLine.bind(this));
    } else {
      this._lastLine = null;
      this.complete();
    }
  };
});

// ../voxloom/node_modules/pngjs/lib/filter-parse-async.js
var require_filter_parse_async = __commonJS(function(exports, module) {
  var util = __require("util");
  var ChunkStream = require_chunkstream();
  var Filter = require_filter_parse();
  var FilterAsync = module.exports = function(bitmapInfo) {
    ChunkStream.call(this);
    let buffers = [];
    let that = this;
    this._filter = new Filter(bitmapInfo, {
      read: this.read.bind(this),
      write: function(buffer) {
        buffers.push(buffer);
      },
      complete: function() {
        that.emit("complete", Buffer.concat(buffers));
      }
    });
    this._filter.start();
  };
  util.inherits(FilterAsync, ChunkStream);
});

// ../voxloom/node_modules/pngjs/lib/constants.js
var require_constants = __commonJS(function(exports, module) {
  module.exports = {
    PNG_SIGNATURE: [137, 80, 78, 71, 13, 10, 26, 10],
    TYPE_IHDR: 1229472850,
    TYPE_IEND: 1229278788,
    TYPE_IDAT: 1229209940,
    TYPE_PLTE: 1347179589,
    TYPE_tRNS: 1951551059,
    TYPE_gAMA: 1732332865,
    COLORTYPE_GRAYSCALE: 0,
    COLORTYPE_PALETTE: 1,
    COLORTYPE_COLOR: 2,
    COLORTYPE_ALPHA: 4,
    COLORTYPE_PALETTE_COLOR: 3,
    COLORTYPE_COLOR_ALPHA: 6,
    COLORTYPE_TO_BPP_MAP: {
      0: 1,
      2: 3,
      3: 1,
      4: 2,
      6: 4
    },
    GAMMA_DIVISION: 1e5
  };
});

// ../voxloom/node_modules/pngjs/lib/crc.js
var require_crc = __commonJS(function(exports, module) {
  var crcTable = [];
  (function() {
    for (let i = 0;i < 256; i++) {
      let currentCrc = i;
      for (let j = 0;j < 8; j++) {
        if (currentCrc & 1) {
          currentCrc = 3988292384 ^ currentCrc >>> 1;
        } else {
          currentCrc = currentCrc >>> 1;
        }
      }
      crcTable[i] = currentCrc;
    }
  })();
  var CrcCalculator = module.exports = function() {
    this._crc = -1;
  };
  CrcCalculator.prototype.write = function(data) {
    for (let i = 0;i < data.length; i++) {
      this._crc = crcTable[(this._crc ^ data[i]) & 255] ^ this._crc >>> 8;
    }
    return true;
  };
  CrcCalculator.prototype.crc32 = function() {
    return this._crc ^ -1;
  };
  CrcCalculator.crc32 = function(buf) {
    let crc = -1;
    for (let i = 0;i < buf.length; i++) {
      crc = crcTable[(crc ^ buf[i]) & 255] ^ crc >>> 8;
    }
    return crc ^ -1;
  };
});

// ../voxloom/node_modules/pngjs/lib/parser.js
var require_parser = __commonJS(function(exports, module) {
  var constants = require_constants();
  var CrcCalculator = require_crc();
  var Parser = module.exports = function(options, dependencies) {
    this._options = options;
    options.checkCRC = options.checkCRC !== false;
    this._hasIHDR = false;
    this._hasIEND = false;
    this._emittedHeadersFinished = false;
    this._palette = [];
    this._colorType = 0;
    this._chunks = {};
    this._chunks[constants.TYPE_IHDR] = this._handleIHDR.bind(this);
    this._chunks[constants.TYPE_IEND] = this._handleIEND.bind(this);
    this._chunks[constants.TYPE_IDAT] = this._handleIDAT.bind(this);
    this._chunks[constants.TYPE_PLTE] = this._handlePLTE.bind(this);
    this._chunks[constants.TYPE_tRNS] = this._handleTRNS.bind(this);
    this._chunks[constants.TYPE_gAMA] = this._handleGAMA.bind(this);
    this.read = dependencies.read;
    this.error = dependencies.error;
    this.metadata = dependencies.metadata;
    this.gamma = dependencies.gamma;
    this.transColor = dependencies.transColor;
    this.palette = dependencies.palette;
    this.parsed = dependencies.parsed;
    this.inflateData = dependencies.inflateData;
    this.finished = dependencies.finished;
    this.simpleTransparency = dependencies.simpleTransparency;
    this.headersFinished = dependencies.headersFinished || function() {};
  };
  Parser.prototype.start = function() {
    this.read(constants.PNG_SIGNATURE.length, this._parseSignature.bind(this));
  };
  Parser.prototype._parseSignature = function(data) {
    let signature = constants.PNG_SIGNATURE;
    for (let i = 0;i < signature.length; i++) {
      if (data[i] !== signature[i]) {
        this.error(new Error("Invalid file signature"));
        return;
      }
    }
    this.read(8, this._parseChunkBegin.bind(this));
  };
  Parser.prototype._parseChunkBegin = function(data) {
    let length = data.readUInt32BE(0);
    let type = data.readUInt32BE(4);
    let name = "";
    for (let i = 4;i < 8; i++) {
      name += String.fromCharCode(data[i]);
    }
    let ancillary = Boolean(data[4] & 32);
    if (!this._hasIHDR && type !== constants.TYPE_IHDR) {
      this.error(new Error("Expected IHDR on beggining"));
      return;
    }
    this._crc = new CrcCalculator;
    this._crc.write(Buffer.from(name));
    if (this._chunks[type]) {
      return this._chunks[type](length);
    }
    if (!ancillary) {
      this.error(new Error("Unsupported critical chunk type " + name));
      return;
    }
    this.read(length + 4, this._skipChunk.bind(this));
  };
  Parser.prototype._skipChunk = function() {
    this.read(8, this._parseChunkBegin.bind(this));
  };
  Parser.prototype._handleChunkEnd = function() {
    this.read(4, this._parseChunkEnd.bind(this));
  };
  Parser.prototype._parseChunkEnd = function(data) {
    let fileCrc = data.readInt32BE(0);
    let calcCrc = this._crc.crc32();
    if (this._options.checkCRC && calcCrc !== fileCrc) {
      this.error(new Error("Crc error - " + fileCrc + " - " + calcCrc));
      return;
    }
    if (!this._hasIEND) {
      this.read(8, this._parseChunkBegin.bind(this));
    }
  };
  Parser.prototype._handleIHDR = function(length) {
    this.read(length, this._parseIHDR.bind(this));
  };
  Parser.prototype._parseIHDR = function(data) {
    this._crc.write(data);
    let width = data.readUInt32BE(0);
    let height = data.readUInt32BE(4);
    let depth = data[8];
    let colorType = data[9];
    let compr = data[10];
    let filter = data[11];
    let interlace = data[12];
    if (depth !== 8 && depth !== 4 && depth !== 2 && depth !== 1 && depth !== 16) {
      this.error(new Error("Unsupported bit depth " + depth));
      return;
    }
    if (!(colorType in constants.COLORTYPE_TO_BPP_MAP)) {
      this.error(new Error("Unsupported color type"));
      return;
    }
    if (compr !== 0) {
      this.error(new Error("Unsupported compression method"));
      return;
    }
    if (filter !== 0) {
      this.error(new Error("Unsupported filter method"));
      return;
    }
    if (interlace !== 0 && interlace !== 1) {
      this.error(new Error("Unsupported interlace method"));
      return;
    }
    this._colorType = colorType;
    let bpp = constants.COLORTYPE_TO_BPP_MAP[this._colorType];
    this._hasIHDR = true;
    this.metadata({
      width,
      height,
      depth,
      interlace: Boolean(interlace),
      palette: Boolean(colorType & constants.COLORTYPE_PALETTE),
      color: Boolean(colorType & constants.COLORTYPE_COLOR),
      alpha: Boolean(colorType & constants.COLORTYPE_ALPHA),
      bpp,
      colorType
    });
    this._handleChunkEnd();
  };
  Parser.prototype._handlePLTE = function(length) {
    this.read(length, this._parsePLTE.bind(this));
  };
  Parser.prototype._parsePLTE = function(data) {
    this._crc.write(data);
    let entries = Math.floor(data.length / 3);
    for (let i = 0;i < entries; i++) {
      this._palette.push([data[i * 3], data[i * 3 + 1], data[i * 3 + 2], 255]);
    }
    this.palette(this._palette);
    this._handleChunkEnd();
  };
  Parser.prototype._handleTRNS = function(length) {
    this.simpleTransparency();
    this.read(length, this._parseTRNS.bind(this));
  };
  Parser.prototype._parseTRNS = function(data) {
    this._crc.write(data);
    if (this._colorType === constants.COLORTYPE_PALETTE_COLOR) {
      if (this._palette.length === 0) {
        this.error(new Error("Transparency chunk must be after palette"));
        return;
      }
      if (data.length > this._palette.length) {
        this.error(new Error("More transparent colors than palette size"));
        return;
      }
      for (let i = 0;i < data.length; i++) {
        this._palette[i][3] = data[i];
      }
      this.palette(this._palette);
    }
    if (this._colorType === constants.COLORTYPE_GRAYSCALE) {
      this.transColor([data.readUInt16BE(0)]);
    }
    if (this._colorType === constants.COLORTYPE_COLOR) {
      this.transColor([
        data.readUInt16BE(0),
        data.readUInt16BE(2),
        data.readUInt16BE(4)
      ]);
    }
    this._handleChunkEnd();
  };
  Parser.prototype._handleGAMA = function(length) {
    this.read(length, this._parseGAMA.bind(this));
  };
  Parser.prototype._parseGAMA = function(data) {
    this._crc.write(data);
    this.gamma(data.readUInt32BE(0) / constants.GAMMA_DIVISION);
    this._handleChunkEnd();
  };
  Parser.prototype._handleIDAT = function(length) {
    if (!this._emittedHeadersFinished) {
      this._emittedHeadersFinished = true;
      this.headersFinished();
    }
    this.read(-length, this._parseIDAT.bind(this, length));
  };
  Parser.prototype._parseIDAT = function(length, data) {
    this._crc.write(data);
    if (this._colorType === constants.COLORTYPE_PALETTE_COLOR && this._palette.length === 0) {
      throw new Error("Expected palette not found");
    }
    this.inflateData(data);
    let leftOverLength = length - data.length;
    if (leftOverLength > 0) {
      this._handleIDAT(leftOverLength);
    } else {
      this._handleChunkEnd();
    }
  };
  Parser.prototype._handleIEND = function(length) {
    this.read(length, this._parseIEND.bind(this));
  };
  Parser.prototype._parseIEND = function(data) {
    this._crc.write(data);
    this._hasIEND = true;
    this._handleChunkEnd();
    if (this.finished) {
      this.finished();
    }
  };
});

// ../voxloom/node_modules/pngjs/lib/bitmapper.js
var require_bitmapper = __commonJS(function(exports) {
  var interlaceUtils = require_interlace();
  var pixelBppMapper = [
    function() {},
    function(pxData, data, pxPos, rawPos) {
      if (rawPos === data.length) {
        throw new Error("Ran out of data");
      }
      let pixel = data[rawPos];
      pxData[pxPos] = pixel;
      pxData[pxPos + 1] = pixel;
      pxData[pxPos + 2] = pixel;
      pxData[pxPos + 3] = 255;
    },
    function(pxData, data, pxPos, rawPos) {
      if (rawPos + 1 >= data.length) {
        throw new Error("Ran out of data");
      }
      let pixel = data[rawPos];
      pxData[pxPos] = pixel;
      pxData[pxPos + 1] = pixel;
      pxData[pxPos + 2] = pixel;
      pxData[pxPos + 3] = data[rawPos + 1];
    },
    function(pxData, data, pxPos, rawPos) {
      if (rawPos + 2 >= data.length) {
        throw new Error("Ran out of data");
      }
      pxData[pxPos] = data[rawPos];
      pxData[pxPos + 1] = data[rawPos + 1];
      pxData[pxPos + 2] = data[rawPos + 2];
      pxData[pxPos + 3] = 255;
    },
    function(pxData, data, pxPos, rawPos) {
      if (rawPos + 3 >= data.length) {
        throw new Error("Ran out of data");
      }
      pxData[pxPos] = data[rawPos];
      pxData[pxPos + 1] = data[rawPos + 1];
      pxData[pxPos + 2] = data[rawPos + 2];
      pxData[pxPos + 3] = data[rawPos + 3];
    }
  ];
  var pixelBppCustomMapper = [
    function() {},
    function(pxData, pixelData, pxPos, maxBit) {
      let pixel = pixelData[0];
      pxData[pxPos] = pixel;
      pxData[pxPos + 1] = pixel;
      pxData[pxPos + 2] = pixel;
      pxData[pxPos + 3] = maxBit;
    },
    function(pxData, pixelData, pxPos) {
      let pixel = pixelData[0];
      pxData[pxPos] = pixel;
      pxData[pxPos + 1] = pixel;
      pxData[pxPos + 2] = pixel;
      pxData[pxPos + 3] = pixelData[1];
    },
    function(pxData, pixelData, pxPos, maxBit) {
      pxData[pxPos] = pixelData[0];
      pxData[pxPos + 1] = pixelData[1];
      pxData[pxPos + 2] = pixelData[2];
      pxData[pxPos + 3] = maxBit;
    },
    function(pxData, pixelData, pxPos) {
      pxData[pxPos] = pixelData[0];
      pxData[pxPos + 1] = pixelData[1];
      pxData[pxPos + 2] = pixelData[2];
      pxData[pxPos + 3] = pixelData[3];
    }
  ];
  function bitRetriever(data, depth) {
    let leftOver = [];
    let i = 0;
    function split() {
      if (i === data.length) {
        throw new Error("Ran out of data");
      }
      let byte = data[i];
      i++;
      let byte8, byte7, byte6, byte5, byte4, byte3, byte2, byte1;
      switch (depth) {
        default:
          throw new Error("unrecognised depth");
        case 16:
          byte2 = data[i];
          i++;
          leftOver.push((byte << 8) + byte2);
          break;
        case 4:
          byte2 = byte & 15;
          byte1 = byte >> 4;
          leftOver.push(byte1, byte2);
          break;
        case 2:
          byte4 = byte & 3;
          byte3 = byte >> 2 & 3;
          byte2 = byte >> 4 & 3;
          byte1 = byte >> 6 & 3;
          leftOver.push(byte1, byte2, byte3, byte4);
          break;
        case 1:
          byte8 = byte & 1;
          byte7 = byte >> 1 & 1;
          byte6 = byte >> 2 & 1;
          byte5 = byte >> 3 & 1;
          byte4 = byte >> 4 & 1;
          byte3 = byte >> 5 & 1;
          byte2 = byte >> 6 & 1;
          byte1 = byte >> 7 & 1;
          leftOver.push(byte1, byte2, byte3, byte4, byte5, byte6, byte7, byte8);
          break;
      }
    }
    return {
      get: function(count) {
        while (leftOver.length < count) {
          split();
        }
        let returner = leftOver.slice(0, count);
        leftOver = leftOver.slice(count);
        return returner;
      },
      resetAfterLine: function() {
        leftOver.length = 0;
      },
      end: function() {
        if (i !== data.length) {
          throw new Error("extra data found");
        }
      }
    };
  }
  function mapImage8Bit(image, pxData, getPxPos, bpp, data, rawPos) {
    let imageWidth = image.width;
    let imageHeight = image.height;
    let imagePass = image.index;
    for (let y = 0;y < imageHeight; y++) {
      for (let x = 0;x < imageWidth; x++) {
        let pxPos = getPxPos(x, y, imagePass);
        pixelBppMapper[bpp](pxData, data, pxPos, rawPos);
        rawPos += bpp;
      }
    }
    return rawPos;
  }
  function mapImageCustomBit(image, pxData, getPxPos, bpp, bits, maxBit) {
    let imageWidth = image.width;
    let imageHeight = image.height;
    let imagePass = image.index;
    for (let y = 0;y < imageHeight; y++) {
      for (let x = 0;x < imageWidth; x++) {
        let pixelData = bits.get(bpp);
        let pxPos = getPxPos(x, y, imagePass);
        pixelBppCustomMapper[bpp](pxData, pixelData, pxPos, maxBit);
      }
      bits.resetAfterLine();
    }
  }
  exports.dataToBitMap = function(data, bitmapInfo) {
    let width = bitmapInfo.width;
    let height = bitmapInfo.height;
    let depth = bitmapInfo.depth;
    let bpp = bitmapInfo.bpp;
    let interlace = bitmapInfo.interlace;
    let bits;
    if (depth !== 8) {
      bits = bitRetriever(data, depth);
    }
    let pxData;
    if (depth <= 8) {
      pxData = Buffer.alloc(width * height * 4);
    } else {
      pxData = new Uint16Array(width * height * 4);
    }
    let maxBit = Math.pow(2, depth) - 1;
    let rawPos = 0;
    let images;
    let getPxPos;
    if (interlace) {
      images = interlaceUtils.getImagePasses(width, height);
      getPxPos = interlaceUtils.getInterlaceIterator(width, height);
    } else {
      let nonInterlacedPxPos = 0;
      getPxPos = function() {
        let returner = nonInterlacedPxPos;
        nonInterlacedPxPos += 4;
        return returner;
      };
      images = [{ width, height }];
    }
    for (let imageIndex = 0;imageIndex < images.length; imageIndex++) {
      if (depth === 8) {
        rawPos = mapImage8Bit(images[imageIndex], pxData, getPxPos, bpp, data, rawPos);
      } else {
        mapImageCustomBit(images[imageIndex], pxData, getPxPos, bpp, bits, maxBit);
      }
    }
    if (depth === 8) {
      if (rawPos !== data.length) {
        throw new Error("extra data found");
      }
    } else {
      bits.end();
    }
    return pxData;
  };
});

// ../voxloom/node_modules/pngjs/lib/format-normaliser.js
var require_format_normaliser = __commonJS(function(exports, module) {
  function dePalette(indata, outdata, width, height, palette) {
    let pxPos = 0;
    for (let y = 0;y < height; y++) {
      for (let x = 0;x < width; x++) {
        let color = palette[indata[pxPos]];
        if (!color) {
          throw new Error("index " + indata[pxPos] + " not in palette");
        }
        for (let i = 0;i < 4; i++) {
          outdata[pxPos + i] = color[i];
        }
        pxPos += 4;
      }
    }
  }
  function replaceTransparentColor(indata, outdata, width, height, transColor) {
    let pxPos = 0;
    for (let y = 0;y < height; y++) {
      for (let x = 0;x < width; x++) {
        let makeTrans = false;
        if (transColor.length === 1) {
          if (transColor[0] === indata[pxPos]) {
            makeTrans = true;
          }
        } else if (transColor[0] === indata[pxPos] && transColor[1] === indata[pxPos + 1] && transColor[2] === indata[pxPos + 2]) {
          makeTrans = true;
        }
        if (makeTrans) {
          for (let i = 0;i < 4; i++) {
            outdata[pxPos + i] = 0;
          }
        }
        pxPos += 4;
      }
    }
  }
  function scaleDepth(indata, outdata, width, height, depth) {
    let maxOutSample = 255;
    let maxInSample = Math.pow(2, depth) - 1;
    let pxPos = 0;
    for (let y = 0;y < height; y++) {
      for (let x = 0;x < width; x++) {
        for (let i = 0;i < 4; i++) {
          outdata[pxPos + i] = Math.floor(indata[pxPos + i] * maxOutSample / maxInSample + 0.5);
        }
        pxPos += 4;
      }
    }
  }
  module.exports = function(indata, imageData) {
    let depth = imageData.depth;
    let width = imageData.width;
    let height = imageData.height;
    let colorType = imageData.colorType;
    let transColor = imageData.transColor;
    let palette = imageData.palette;
    let outdata = indata;
    if (colorType === 3) {
      dePalette(indata, outdata, width, height, palette);
    } else {
      if (transColor) {
        replaceTransparentColor(indata, outdata, width, height, transColor);
      }
      if (depth !== 8) {
        if (depth === 16) {
          outdata = Buffer.alloc(width * height * 4);
        }
        scaleDepth(indata, outdata, width, height, depth);
      }
    }
    return outdata;
  };
});

// ../voxloom/node_modules/pngjs/lib/parser-async.js
var require_parser_async = __commonJS(function(exports, module) {
  var util = __require("util");
  var zlib = __require("zlib");
  var ChunkStream = require_chunkstream();
  var FilterAsync = require_filter_parse_async();
  var Parser = require_parser();
  var bitmapper = require_bitmapper();
  var formatNormaliser = require_format_normaliser();
  var ParserAsync = module.exports = function(options) {
    ChunkStream.call(this);
    this._parser = new Parser(options, {
      read: this.read.bind(this),
      error: this._handleError.bind(this),
      metadata: this._handleMetaData.bind(this),
      gamma: this.emit.bind(this, "gamma"),
      palette: this._handlePalette.bind(this),
      transColor: this._handleTransColor.bind(this),
      finished: this._finished.bind(this),
      inflateData: this._inflateData.bind(this),
      simpleTransparency: this._simpleTransparency.bind(this),
      headersFinished: this._headersFinished.bind(this)
    });
    this._options = options;
    this.writable = true;
    this._parser.start();
  };
  util.inherits(ParserAsync, ChunkStream);
  ParserAsync.prototype._handleError = function(err) {
    this.emit("error", err);
    this.writable = false;
    this.destroy();
    if (this._inflate && this._inflate.destroy) {
      this._inflate.destroy();
    }
    if (this._filter) {
      this._filter.destroy();
      this._filter.on("error", function() {});
    }
    this.errord = true;
  };
  ParserAsync.prototype._inflateData = function(data) {
    if (!this._inflate) {
      if (this._bitmapInfo.interlace) {
        this._inflate = zlib.createInflate();
        this._inflate.on("error", this.emit.bind(this, "error"));
        this._filter.on("complete", this._complete.bind(this));
        this._inflate.pipe(this._filter);
      } else {
        let rowSize = (this._bitmapInfo.width * this._bitmapInfo.bpp * this._bitmapInfo.depth + 7 >> 3) + 1;
        let imageSize = rowSize * this._bitmapInfo.height;
        let chunkSize = Math.max(imageSize, zlib.Z_MIN_CHUNK);
        this._inflate = zlib.createInflate({ chunkSize });
        let leftToInflate = imageSize;
        let emitError = this.emit.bind(this, "error");
        this._inflate.on("error", function(err) {
          if (!leftToInflate) {
            return;
          }
          emitError(err);
        });
        this._filter.on("complete", this._complete.bind(this));
        let filterWrite = this._filter.write.bind(this._filter);
        this._inflate.on("data", function(chunk) {
          if (!leftToInflate) {
            return;
          }
          if (chunk.length > leftToInflate) {
            chunk = chunk.slice(0, leftToInflate);
          }
          leftToInflate -= chunk.length;
          filterWrite(chunk);
        });
        this._inflate.on("end", this._filter.end.bind(this._filter));
      }
    }
    this._inflate.write(data);
  };
  ParserAsync.prototype._handleMetaData = function(metaData) {
    this._metaData = metaData;
    this._bitmapInfo = Object.create(metaData);
    this._filter = new FilterAsync(this._bitmapInfo);
  };
  ParserAsync.prototype._handleTransColor = function(transColor) {
    this._bitmapInfo.transColor = transColor;
  };
  ParserAsync.prototype._handlePalette = function(palette) {
    this._bitmapInfo.palette = palette;
  };
  ParserAsync.prototype._simpleTransparency = function() {
    this._metaData.alpha = true;
  };
  ParserAsync.prototype._headersFinished = function() {
    this.emit("metadata", this._metaData);
  };
  ParserAsync.prototype._finished = function() {
    if (this.errord) {
      return;
    }
    if (!this._inflate) {
      this.emit("error", "No Inflate block");
    } else {
      this._inflate.end();
    }
  };
  ParserAsync.prototype._complete = function(filteredData) {
    if (this.errord) {
      return;
    }
    let normalisedBitmapData;
    try {
      let bitmapData = bitmapper.dataToBitMap(filteredData, this._bitmapInfo);
      normalisedBitmapData = formatNormaliser(bitmapData, this._bitmapInfo);
      bitmapData = null;
    } catch (ex) {
      this._handleError(ex);
      return;
    }
    this.emit("parsed", normalisedBitmapData);
  };
});

// ../voxloom/node_modules/pngjs/lib/bitpacker.js
var require_bitpacker = __commonJS(function(exports, module) {
  var constants = require_constants();
  module.exports = function(dataIn, width, height, options) {
    let outHasAlpha = [constants.COLORTYPE_COLOR_ALPHA, constants.COLORTYPE_ALPHA].indexOf(options.colorType) !== -1;
    if (options.colorType === options.inputColorType) {
      let bigEndian = function() {
        let buffer = new ArrayBuffer(2);
        new DataView(buffer).setInt16(0, 256, true);
        return new Int16Array(buffer)[0] !== 256;
      }();
      if (options.bitDepth === 8 || options.bitDepth === 16 && bigEndian) {
        return dataIn;
      }
    }
    let data = options.bitDepth !== 16 ? dataIn : new Uint16Array(dataIn.buffer);
    let maxValue = 255;
    let inBpp = constants.COLORTYPE_TO_BPP_MAP[options.inputColorType];
    if (inBpp === 4 && !options.inputHasAlpha) {
      inBpp = 3;
    }
    let outBpp = constants.COLORTYPE_TO_BPP_MAP[options.colorType];
    if (options.bitDepth === 16) {
      maxValue = 65535;
      outBpp *= 2;
    }
    let outData = Buffer.alloc(width * height * outBpp);
    let inIndex = 0;
    let outIndex = 0;
    let bgColor = options.bgColor || {};
    if (bgColor.red === undefined) {
      bgColor.red = maxValue;
    }
    if (bgColor.green === undefined) {
      bgColor.green = maxValue;
    }
    if (bgColor.blue === undefined) {
      bgColor.blue = maxValue;
    }
    function getRGBA() {
      let red;
      let green;
      let blue;
      let alpha = maxValue;
      switch (options.inputColorType) {
        case constants.COLORTYPE_COLOR_ALPHA:
          alpha = data[inIndex + 3];
          red = data[inIndex];
          green = data[inIndex + 1];
          blue = data[inIndex + 2];
          break;
        case constants.COLORTYPE_COLOR:
          red = data[inIndex];
          green = data[inIndex + 1];
          blue = data[inIndex + 2];
          break;
        case constants.COLORTYPE_ALPHA:
          alpha = data[inIndex + 1];
          red = data[inIndex];
          green = red;
          blue = red;
          break;
        case constants.COLORTYPE_GRAYSCALE:
          red = data[inIndex];
          green = red;
          blue = red;
          break;
        default:
          throw new Error("input color type:" + options.inputColorType + " is not supported at present");
      }
      if (options.inputHasAlpha) {
        if (!outHasAlpha) {
          alpha /= maxValue;
          red = Math.min(Math.max(Math.round((1 - alpha) * bgColor.red + alpha * red), 0), maxValue);
          green = Math.min(Math.max(Math.round((1 - alpha) * bgColor.green + alpha * green), 0), maxValue);
          blue = Math.min(Math.max(Math.round((1 - alpha) * bgColor.blue + alpha * blue), 0), maxValue);
        }
      }
      return { red, green, blue, alpha };
    }
    for (let y = 0;y < height; y++) {
      for (let x = 0;x < width; x++) {
        let rgba = getRGBA(data, inIndex);
        switch (options.colorType) {
          case constants.COLORTYPE_COLOR_ALPHA:
          case constants.COLORTYPE_COLOR:
            if (options.bitDepth === 8) {
              outData[outIndex] = rgba.red;
              outData[outIndex + 1] = rgba.green;
              outData[outIndex + 2] = rgba.blue;
              if (outHasAlpha) {
                outData[outIndex + 3] = rgba.alpha;
              }
            } else {
              outData.writeUInt16BE(rgba.red, outIndex);
              outData.writeUInt16BE(rgba.green, outIndex + 2);
              outData.writeUInt16BE(rgba.blue, outIndex + 4);
              if (outHasAlpha) {
                outData.writeUInt16BE(rgba.alpha, outIndex + 6);
              }
            }
            break;
          case constants.COLORTYPE_ALPHA:
          case constants.COLORTYPE_GRAYSCALE: {
            let grayscale = (rgba.red + rgba.green + rgba.blue) / 3;
            if (options.bitDepth === 8) {
              outData[outIndex] = grayscale;
              if (outHasAlpha) {
                outData[outIndex + 1] = rgba.alpha;
              }
            } else {
              outData.writeUInt16BE(grayscale, outIndex);
              if (outHasAlpha) {
                outData.writeUInt16BE(rgba.alpha, outIndex + 2);
              }
            }
            break;
          }
          default:
            throw new Error("unrecognised color Type " + options.colorType);
        }
        inIndex += inBpp;
        outIndex += outBpp;
      }
    }
    return outData;
  };
});

// ../voxloom/node_modules/pngjs/lib/filter-pack.js
var require_filter_pack = __commonJS(function(exports, module) {
  var paethPredictor = require_paeth_predictor();
  function filterNone(pxData, pxPos, byteWidth, rawData, rawPos) {
    for (let x = 0;x < byteWidth; x++) {
      rawData[rawPos + x] = pxData[pxPos + x];
    }
  }
  function filterSumNone(pxData, pxPos, byteWidth) {
    let sum = 0;
    let length = pxPos + byteWidth;
    for (let i = pxPos;i < length; i++) {
      sum += Math.abs(pxData[i]);
    }
    return sum;
  }
  function filterSub(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let val = pxData[pxPos + x] - left;
      rawData[rawPos + x] = val;
    }
  }
  function filterSumSub(pxData, pxPos, byteWidth, bpp) {
    let sum = 0;
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let val = pxData[pxPos + x] - left;
      sum += Math.abs(val);
    }
    return sum;
  }
  function filterUp(pxData, pxPos, byteWidth, rawData, rawPos) {
    for (let x = 0;x < byteWidth; x++) {
      let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
      let val = pxData[pxPos + x] - up;
      rawData[rawPos + x] = val;
    }
  }
  function filterSumUp(pxData, pxPos, byteWidth) {
    let sum = 0;
    let length = pxPos + byteWidth;
    for (let x = pxPos;x < length; x++) {
      let up = pxPos > 0 ? pxData[x - byteWidth] : 0;
      let val = pxData[x] - up;
      sum += Math.abs(val);
    }
    return sum;
  }
  function filterAvg(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
      let val = pxData[pxPos + x] - (left + up >> 1);
      rawData[rawPos + x] = val;
    }
  }
  function filterSumAvg(pxData, pxPos, byteWidth, bpp) {
    let sum = 0;
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
      let val = pxData[pxPos + x] - (left + up >> 1);
      sum += Math.abs(val);
    }
    return sum;
  }
  function filterPaeth(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
      let upleft = pxPos > 0 && x >= bpp ? pxData[pxPos + x - (byteWidth + bpp)] : 0;
      let val = pxData[pxPos + x] - paethPredictor(left, up, upleft);
      rawData[rawPos + x] = val;
    }
  }
  function filterSumPaeth(pxData, pxPos, byteWidth, bpp) {
    let sum = 0;
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
      let upleft = pxPos > 0 && x >= bpp ? pxData[pxPos + x - (byteWidth + bpp)] : 0;
      let val = pxData[pxPos + x] - paethPredictor(left, up, upleft);
      sum += Math.abs(val);
    }
    return sum;
  }
  var filters = {
    0: filterNone,
    1: filterSub,
    2: filterUp,
    3: filterAvg,
    4: filterPaeth
  };
  var filterSums = {
    0: filterSumNone,
    1: filterSumSub,
    2: filterSumUp,
    3: filterSumAvg,
    4: filterSumPaeth
  };
  module.exports = function(pxData, width, height, options, bpp) {
    let filterTypes;
    if (!("filterType" in options) || options.filterType === -1) {
      filterTypes = [0, 1, 2, 3, 4];
    } else if (typeof options.filterType === "number") {
      filterTypes = [options.filterType];
    } else {
      throw new Error("unrecognised filter types");
    }
    if (options.bitDepth === 16) {
      bpp *= 2;
    }
    let byteWidth = width * bpp;
    let rawPos = 0;
    let pxPos = 0;
    let rawData = Buffer.alloc((byteWidth + 1) * height);
    let sel = filterTypes[0];
    for (let y = 0;y < height; y++) {
      if (filterTypes.length > 1) {
        let min = Infinity;
        for (let i = 0;i < filterTypes.length; i++) {
          let sum = filterSums[filterTypes[i]](pxData, pxPos, byteWidth, bpp);
          if (sum < min) {
            sel = filterTypes[i];
            min = sum;
          }
        }
      }
      rawData[rawPos] = sel;
      rawPos++;
      filters[sel](pxData, pxPos, byteWidth, rawData, rawPos, bpp);
      rawPos += byteWidth;
      pxPos += byteWidth;
    }
    return rawData;
  };
});

// ../voxloom/node_modules/pngjs/lib/packer.js
var require_packer = __commonJS(function(exports, module) {
  var constants = require_constants();
  var CrcStream = require_crc();
  var bitPacker = require_bitpacker();
  var filter = require_filter_pack();
  var zlib = __require("zlib");
  var Packer = module.exports = function(options) {
    this._options = options;
    options.deflateChunkSize = options.deflateChunkSize || 32 * 1024;
    options.deflateLevel = options.deflateLevel != null ? options.deflateLevel : 9;
    options.deflateStrategy = options.deflateStrategy != null ? options.deflateStrategy : 3;
    options.inputHasAlpha = options.inputHasAlpha != null ? options.inputHasAlpha : true;
    options.deflateFactory = options.deflateFactory || zlib.createDeflate;
    options.bitDepth = options.bitDepth || 8;
    options.colorType = typeof options.colorType === "number" ? options.colorType : constants.COLORTYPE_COLOR_ALPHA;
    options.inputColorType = typeof options.inputColorType === "number" ? options.inputColorType : constants.COLORTYPE_COLOR_ALPHA;
    if ([
      constants.COLORTYPE_GRAYSCALE,
      constants.COLORTYPE_COLOR,
      constants.COLORTYPE_COLOR_ALPHA,
      constants.COLORTYPE_ALPHA
    ].indexOf(options.colorType) === -1) {
      throw new Error("option color type:" + options.colorType + " is not supported at present");
    }
    if ([
      constants.COLORTYPE_GRAYSCALE,
      constants.COLORTYPE_COLOR,
      constants.COLORTYPE_COLOR_ALPHA,
      constants.COLORTYPE_ALPHA
    ].indexOf(options.inputColorType) === -1) {
      throw new Error("option input color type:" + options.inputColorType + " is not supported at present");
    }
    if (options.bitDepth !== 8 && options.bitDepth !== 16) {
      throw new Error("option bit depth:" + options.bitDepth + " is not supported at present");
    }
  };
  Packer.prototype.getDeflateOptions = function() {
    return {
      chunkSize: this._options.deflateChunkSize,
      level: this._options.deflateLevel,
      strategy: this._options.deflateStrategy
    };
  };
  Packer.prototype.createDeflate = function() {
    return this._options.deflateFactory(this.getDeflateOptions());
  };
  Packer.prototype.filterData = function(data, width, height) {
    let packedData = bitPacker(data, width, height, this._options);
    let bpp = constants.COLORTYPE_TO_BPP_MAP[this._options.colorType];
    let filteredData = filter(packedData, width, height, this._options, bpp);
    return filteredData;
  };
  Packer.prototype._packChunk = function(type, data) {
    let len = data ? data.length : 0;
    let buf = Buffer.alloc(len + 12);
    buf.writeUInt32BE(len, 0);
    buf.writeUInt32BE(type, 4);
    if (data) {
      data.copy(buf, 8);
    }
    buf.writeInt32BE(CrcStream.crc32(buf.slice(4, buf.length - 4)), buf.length - 4);
    return buf;
  };
  Packer.prototype.packGAMA = function(gamma) {
    let buf = Buffer.alloc(4);
    buf.writeUInt32BE(Math.floor(gamma * constants.GAMMA_DIVISION), 0);
    return this._packChunk(constants.TYPE_gAMA, buf);
  };
  Packer.prototype.packIHDR = function(width, height) {
    let buf = Buffer.alloc(13);
    buf.writeUInt32BE(width, 0);
    buf.writeUInt32BE(height, 4);
    buf[8] = this._options.bitDepth;
    buf[9] = this._options.colorType;
    buf[10] = 0;
    buf[11] = 0;
    buf[12] = 0;
    return this._packChunk(constants.TYPE_IHDR, buf);
  };
  Packer.prototype.packIDAT = function(data) {
    return this._packChunk(constants.TYPE_IDAT, data);
  };
  Packer.prototype.packIEND = function() {
    return this._packChunk(constants.TYPE_IEND, null);
  };
});

// ../voxloom/node_modules/pngjs/lib/packer-async.js
var require_packer_async = __commonJS(function(exports, module) {
  var util = __require("util");
  var Stream = __require("stream");
  var constants = require_constants();
  var Packer = require_packer();
  var PackerAsync = module.exports = function(opt) {
    Stream.call(this);
    let options = opt || {};
    this._packer = new Packer(options);
    this._deflate = this._packer.createDeflate();
    this.readable = true;
  };
  util.inherits(PackerAsync, Stream);
  PackerAsync.prototype.pack = function(data, width, height, gamma) {
    this.emit("data", Buffer.from(constants.PNG_SIGNATURE));
    this.emit("data", this._packer.packIHDR(width, height));
    if (gamma) {
      this.emit("data", this._packer.packGAMA(gamma));
    }
    let filteredData = this._packer.filterData(data, width, height);
    this._deflate.on("error", this.emit.bind(this, "error"));
    this._deflate.on("data", function(compressedData) {
      this.emit("data", this._packer.packIDAT(compressedData));
    }.bind(this));
    this._deflate.on("end", function() {
      this.emit("data", this._packer.packIEND());
      this.emit("end");
    }.bind(this));
    this._deflate.end(filteredData);
  };
});

// ../voxloom/node_modules/pngjs/lib/sync-inflate.js
var require_sync_inflate = __commonJS(function(exports, module) {
  var assert = __require("assert").ok;
  var zlib = __require("zlib");
  var util = __require("util");
  var kMaxLength = __require("buffer").kMaxLength;
  function Inflate(opts) {
    if (!(this instanceof Inflate)) {
      return new Inflate(opts);
    }
    if (opts && opts.chunkSize < zlib.Z_MIN_CHUNK) {
      opts.chunkSize = zlib.Z_MIN_CHUNK;
    }
    zlib.Inflate.call(this, opts);
    this._offset = this._offset === undefined ? this._outOffset : this._offset;
    this._buffer = this._buffer || this._outBuffer;
    if (opts && opts.maxLength != null) {
      this._maxLength = opts.maxLength;
    }
  }
  function createInflate(opts) {
    return new Inflate(opts);
  }
  function _close(engine, callback) {
    if (callback) {
      process.nextTick(callback);
    }
    if (!engine._handle) {
      return;
    }
    engine._handle.close();
    engine._handle = null;
  }
  Inflate.prototype._processChunk = function(chunk, flushFlag, asyncCb) {
    if (typeof asyncCb === "function") {
      return zlib.Inflate._processChunk.call(this, chunk, flushFlag, asyncCb);
    }
    let self = this;
    let availInBefore = chunk && chunk.length;
    let availOutBefore = this._chunkSize - this._offset;
    let leftToInflate = this._maxLength;
    let inOff = 0;
    let buffers = [];
    let nread = 0;
    let error;
    this.on("error", function(err) {
      error = err;
    });
    function handleChunk(availInAfter, availOutAfter) {
      if (self._hadError) {
        return;
      }
      let have = availOutBefore - availOutAfter;
      assert(have >= 0, "have should not go down");
      if (have > 0) {
        let out = self._buffer.slice(self._offset, self._offset + have);
        self._offset += have;
        if (out.length > leftToInflate) {
          out = out.slice(0, leftToInflate);
        }
        buffers.push(out);
        nread += out.length;
        leftToInflate -= out.length;
        if (leftToInflate === 0) {
          return false;
        }
      }
      if (availOutAfter === 0 || self._offset >= self._chunkSize) {
        availOutBefore = self._chunkSize;
        self._offset = 0;
        self._buffer = Buffer.allocUnsafe(self._chunkSize);
      }
      if (availOutAfter === 0) {
        inOff += availInBefore - availInAfter;
        availInBefore = availInAfter;
        return true;
      }
      return false;
    }
    assert(this._handle, "zlib binding closed");
    let res;
    do {
      res = this._handle.writeSync(flushFlag, chunk, inOff, availInBefore, this._buffer, this._offset, availOutBefore);
      res = res || this._writeState;
    } while (!this._hadError && handleChunk(res[0], res[1]));
    if (this._hadError) {
      throw error;
    }
    if (nread >= kMaxLength) {
      _close(this);
      throw new RangeError("Cannot create final Buffer. It would be larger than 0x" + kMaxLength.toString(16) + " bytes");
    }
    let buf = Buffer.concat(buffers, nread);
    _close(this);
    return buf;
  };
  util.inherits(Inflate, zlib.Inflate);
  function zlibBufferSync(engine, buffer) {
    if (typeof buffer === "string") {
      buffer = Buffer.from(buffer);
    }
    if (!(buffer instanceof Buffer)) {
      throw new TypeError("Not a string or buffer");
    }
    let flushFlag = engine._finishFlushFlag;
    if (flushFlag == null) {
      flushFlag = zlib.Z_FINISH;
    }
    return engine._processChunk(buffer, flushFlag);
  }
  function inflateSync(buffer, opts) {
    return zlibBufferSync(new Inflate(opts), buffer);
  }
  module.exports = exports = inflateSync;
  exports.Inflate = Inflate;
  exports.createInflate = createInflate;
  exports.inflateSync = inflateSync;
});

// ../voxloom/node_modules/pngjs/lib/sync-reader.js
var require_sync_reader = __commonJS(function(exports, module) {
  var SyncReader = module.exports = function(buffer) {
    this._buffer = buffer;
    this._reads = [];
  };
  SyncReader.prototype.read = function(length, callback) {
    this._reads.push({
      length: Math.abs(length),
      allowLess: length < 0,
      func: callback
    });
  };
  SyncReader.prototype.process = function() {
    while (this._reads.length > 0 && this._buffer.length) {
      let read = this._reads[0];
      if (this._buffer.length && (this._buffer.length >= read.length || read.allowLess)) {
        this._reads.shift();
        let buf = this._buffer;
        this._buffer = buf.slice(read.length);
        read.func.call(this, buf.slice(0, read.length));
      } else {
        break;
      }
    }
    if (this._reads.length > 0) {
      return new Error("There are some read requests waitng on finished stream");
    }
    if (this._buffer.length > 0) {
      return new Error("unrecognised content at end of stream");
    }
  };
});

// ../voxloom/node_modules/pngjs/lib/filter-parse-sync.js
var require_filter_parse_sync = __commonJS(function(exports) {
  var SyncReader = require_sync_reader();
  var Filter = require_filter_parse();
  exports.process = function(inBuffer, bitmapInfo) {
    let outBuffers = [];
    let reader = new SyncReader(inBuffer);
    let filter = new Filter(bitmapInfo, {
      read: reader.read.bind(reader),
      write: function(bufferPart) {
        outBuffers.push(bufferPart);
      },
      complete: function() {}
    });
    filter.start();
    reader.process();
    return Buffer.concat(outBuffers);
  };
});

// ../voxloom/node_modules/pngjs/lib/parser-sync.js
var require_parser_sync = __commonJS(function(exports, module) {
  var hasSyncZlib = true;
  var zlib = __require("zlib");
  var inflateSync = require_sync_inflate();
  if (!zlib.deflateSync) {
    hasSyncZlib = false;
  }
  var SyncReader = require_sync_reader();
  var FilterSync = require_filter_parse_sync();
  var Parser = require_parser();
  var bitmapper = require_bitmapper();
  var formatNormaliser = require_format_normaliser();
  module.exports = function(buffer, options) {
    if (!hasSyncZlib) {
      throw new Error("To use the sync capability of this library in old node versions, please pin pngjs to v2.3.0");
    }
    let err;
    function handleError(_err_) {
      err = _err_;
    }
    let metaData;
    function handleMetaData(_metaData_) {
      metaData = _metaData_;
    }
    function handleTransColor(transColor) {
      metaData.transColor = transColor;
    }
    function handlePalette(palette) {
      metaData.palette = palette;
    }
    function handleSimpleTransparency() {
      metaData.alpha = true;
    }
    let gamma;
    function handleGamma(_gamma_) {
      gamma = _gamma_;
    }
    let inflateDataList = [];
    function handleInflateData(inflatedData) {
      inflateDataList.push(inflatedData);
    }
    let reader = new SyncReader(buffer);
    let parser = new Parser(options, {
      read: reader.read.bind(reader),
      error: handleError,
      metadata: handleMetaData,
      gamma: handleGamma,
      palette: handlePalette,
      transColor: handleTransColor,
      inflateData: handleInflateData,
      simpleTransparency: handleSimpleTransparency
    });
    parser.start();
    reader.process();
    if (err) {
      throw err;
    }
    let inflateData = Buffer.concat(inflateDataList);
    inflateDataList.length = 0;
    let inflatedData;
    if (metaData.interlace) {
      inflatedData = zlib.inflateSync(inflateData);
    } else {
      let rowSize = (metaData.width * metaData.bpp * metaData.depth + 7 >> 3) + 1;
      let imageSize = rowSize * metaData.height;
      inflatedData = inflateSync(inflateData, {
        chunkSize: imageSize,
        maxLength: imageSize
      });
    }
    inflateData = null;
    if (!inflatedData || !inflatedData.length) {
      throw new Error("bad png - invalid inflate data response");
    }
    let unfilteredData = FilterSync.process(inflatedData, metaData);
    inflateData = null;
    let bitmapData = bitmapper.dataToBitMap(unfilteredData, metaData);
    unfilteredData = null;
    let normalisedBitmapData = formatNormaliser(bitmapData, metaData);
    metaData.data = normalisedBitmapData;
    metaData.gamma = gamma || 0;
    return metaData;
  };
});

// ../voxloom/node_modules/pngjs/lib/packer-sync.js
var require_packer_sync = __commonJS(function(exports, module) {
  var hasSyncZlib = true;
  var zlib = __require("zlib");
  if (!zlib.deflateSync) {
    hasSyncZlib = false;
  }
  var constants = require_constants();
  var Packer = require_packer();
  module.exports = function(metaData, opt) {
    if (!hasSyncZlib) {
      throw new Error("To use the sync capability of this library in old node versions, please pin pngjs to v2.3.0");
    }
    let options = opt || {};
    let packer = new Packer(options);
    let chunks = [];
    chunks.push(Buffer.from(constants.PNG_SIGNATURE));
    chunks.push(packer.packIHDR(metaData.width, metaData.height));
    if (metaData.gamma) {
      chunks.push(packer.packGAMA(metaData.gamma));
    }
    let filteredData = packer.filterData(metaData.data, metaData.width, metaData.height);
    let compressedData = zlib.deflateSync(filteredData, packer.getDeflateOptions());
    filteredData = null;
    if (!compressedData || !compressedData.length) {
      throw new Error("bad png - invalid compressed data response");
    }
    chunks.push(packer.packIDAT(compressedData));
    chunks.push(packer.packIEND());
    return Buffer.concat(chunks);
  };
});

// ../voxloom/node_modules/pngjs/lib/png-sync.js
var require_png_sync = __commonJS(function(exports) {
  var parse = require_parser_sync();
  var pack = require_packer_sync();
  exports.read = function(buffer, options) {
    return parse(buffer, options || {});
  };
  exports.write = function(png, options) {
    return pack(png, options);
  };
});

// ../voxloom/node_modules/pngjs/lib/png.js
var require_png = __commonJS(function(exports) {
  var util = __require("util");
  var Stream = __require("stream");
  var Parser = require_parser_async();
  var Packer = require_packer_async();
  var PNGSync = require_png_sync();
  var PNG = exports.PNG = function(options) {
    Stream.call(this);
    options = options || {};
    this.width = options.width | 0;
    this.height = options.height | 0;
    this.data = this.width > 0 && this.height > 0 ? Buffer.alloc(4 * this.width * this.height) : null;
    if (options.fill && this.data) {
      this.data.fill(0);
    }
    this.gamma = 0;
    this.readable = this.writable = true;
    this._parser = new Parser(options);
    this._parser.on("error", this.emit.bind(this, "error"));
    this._parser.on("close", this._handleClose.bind(this));
    this._parser.on("metadata", this._metadata.bind(this));
    this._parser.on("gamma", this._gamma.bind(this));
    this._parser.on("parsed", function(data) {
      this.data = data;
      this.emit("parsed", data);
    }.bind(this));
    this._packer = new Packer(options);
    this._packer.on("data", this.emit.bind(this, "data"));
    this._packer.on("end", this.emit.bind(this, "end"));
    this._parser.on("close", this._handleClose.bind(this));
    this._packer.on("error", this.emit.bind(this, "error"));
  };
  util.inherits(PNG, Stream);
  PNG.sync = PNGSync;
  PNG.prototype.pack = function() {
    if (!this.data || !this.data.length) {
      this.emit("error", "No data provided");
      return this;
    }
    process.nextTick(function() {
      this._packer.pack(this.data, this.width, this.height, this.gamma);
    }.bind(this));
    return this;
  };
  PNG.prototype.parse = function(data, callback) {
    if (callback) {
      let onParsed, onError;
      onParsed = function(parsedData) {
        this.removeListener("error", onError);
        this.data = parsedData;
        callback(null, this);
      }.bind(this);
      onError = function(err) {
        this.removeListener("parsed", onParsed);
        callback(err, null);
      }.bind(this);
      this.once("parsed", onParsed);
      this.once("error", onError);
    }
    this.end(data);
    return this;
  };
  PNG.prototype.write = function(data) {
    this._parser.write(data);
    return true;
  };
  PNG.prototype.end = function(data) {
    this._parser.end(data);
  };
  PNG.prototype._metadata = function(metadata) {
    this.width = metadata.width;
    this.height = metadata.height;
    this.emit("metadata", metadata);
  };
  PNG.prototype._gamma = function(gamma) {
    this.gamma = gamma;
  };
  PNG.prototype._handleClose = function() {
    if (!this._parser.writable && !this._packer.readable) {
      this.emit("close");
    }
  };
  PNG.bitblt = function(src, dst, srcX, srcY, width, height, deltaX, deltaY) {
    srcX |= 0;
    srcY |= 0;
    width |= 0;
    height |= 0;
    deltaX |= 0;
    deltaY |= 0;
    if (srcX > src.width || srcY > src.height || srcX + width > src.width || srcY + height > src.height) {
      throw new Error("bitblt reading outside image");
    }
    if (deltaX > dst.width || deltaY > dst.height || deltaX + width > dst.width || deltaY + height > dst.height) {
      throw new Error("bitblt writing outside image");
    }
    for (let y = 0;y < height; y++) {
      src.data.copy(dst.data, (deltaY + y) * dst.width + deltaX << 2, (srcY + y) * src.width + srcX << 2, (srcY + y) * src.width + srcX + width << 2);
    }
  };
  PNG.prototype.bitblt = function(dst, srcX, srcY, width, height, deltaX, deltaY) {
    PNG.bitblt(this, dst, srcX, srcY, width, height, deltaX, deltaY);
    return this;
  };
  PNG.adjustGamma = function(src) {
    if (src.gamma) {
      for (let y = 0;y < src.height; y++) {
        for (let x = 0;x < src.width; x++) {
          let idx = src.width * y + x << 2;
          for (let i = 0;i < 3; i++) {
            let sample = src.data[idx + i] / 255;
            sample = Math.pow(sample, 1 / 2.2 / src.gamma);
            src.data[idx + i] = Math.round(sample * 255);
          }
        }
      }
      src.gamma = 0;
    }
  };
  PNG.prototype.adjustGamma = function() {
    PNG.adjustGamma(this);
  };
});

// ../voxloom/node_modules/qrcode/lib/renderer/utils.js
var require_utils2 = __commonJS(function(exports) {
  function hex2rgba(hex) {
    if (typeof hex === "number") {
      hex = hex.toString();
    }
    if (typeof hex !== "string") {
      throw new Error("Color should be defined as hex string");
    }
    let hexCode = hex.slice().replace("#", "").split("");
    if (hexCode.length < 3 || hexCode.length === 5 || hexCode.length > 8) {
      throw new Error("Invalid hex color: " + hex);
    }
    if (hexCode.length === 3 || hexCode.length === 4) {
      hexCode = Array.prototype.concat.apply([], hexCode.map(function(c) {
        return [c, c];
      }));
    }
    if (hexCode.length === 6)
      hexCode.push("F", "F");
    const hexValue = parseInt(hexCode.join(""), 16);
    return {
      r: hexValue >> 24 & 255,
      g: hexValue >> 16 & 255,
      b: hexValue >> 8 & 255,
      a: hexValue & 255,
      hex: "#" + hexCode.slice(0, 6).join("")
    };
  }
  exports.getOptions = function getOptions(options) {
    if (!options)
      options = {};
    if (!options.color)
      options.color = {};
    const margin = typeof options.margin === "undefined" || options.margin === null || options.margin < 0 ? 4 : options.margin;
    const width = options.width && options.width >= 21 ? options.width : undefined;
    const scale = options.scale || 4;
    return {
      width,
      scale: width ? 4 : scale,
      margin,
      color: {
        dark: hex2rgba(options.color.dark || "#000000ff"),
        light: hex2rgba(options.color.light || "#ffffffff")
      },
      type: options.type,
      rendererOpts: options.rendererOpts || {}
    };
  };
  exports.getScale = function getScale(qrSize, opts) {
    return opts.width && opts.width >= qrSize + opts.margin * 2 ? opts.width / (qrSize + opts.margin * 2) : opts.scale;
  };
  exports.getImageWidth = function getImageWidth(qrSize, opts) {
    const scale = exports.getScale(qrSize, opts);
    return Math.floor((qrSize + opts.margin * 2) * scale);
  };
  exports.qrToImageData = function qrToImageData(imgData, qr, opts) {
    const size = qr.modules.size;
    const data = qr.modules.data;
    const scale = exports.getScale(size, opts);
    const symbolSize = Math.floor((size + opts.margin * 2) * scale);
    const scaledMargin = opts.margin * scale;
    const palette = [opts.color.light, opts.color.dark];
    for (let i = 0;i < symbolSize; i++) {
      for (let j = 0;j < symbolSize; j++) {
        let posDst = (i * symbolSize + j) * 4;
        let pxColor = opts.color.light;
        if (i >= scaledMargin && j >= scaledMargin && i < symbolSize - scaledMargin && j < symbolSize - scaledMargin) {
          const iSrc = Math.floor((i - scaledMargin) / scale);
          const jSrc = Math.floor((j - scaledMargin) / scale);
          pxColor = palette[data[iSrc * size + jSrc] ? 1 : 0];
        }
        imgData[posDst++] = pxColor.r;
        imgData[posDst++] = pxColor.g;
        imgData[posDst++] = pxColor.b;
        imgData[posDst] = pxColor.a;
      }
    }
  };
});

// ../voxloom/node_modules/qrcode/lib/renderer/png.js
var require_png2 = __commonJS(function(exports) {
  var fs = __require("fs");
  var PNG = require_png().PNG;
  var Utils = require_utils2();
  exports.render = function render(qrData, options) {
    const opts = Utils.getOptions(options);
    const pngOpts = opts.rendererOpts;
    const size = Utils.getImageWidth(qrData.modules.size, opts);
    pngOpts.width = size;
    pngOpts.height = size;
    const pngImage = new PNG(pngOpts);
    Utils.qrToImageData(pngImage.data, qrData, opts);
    return pngImage;
  };
  exports.renderToDataURL = function renderToDataURL(qrData, options, cb) {
    if (typeof cb === "undefined") {
      cb = options;
      options = undefined;
    }
    exports.renderToBuffer(qrData, options, function(err, output) {
      if (err)
        cb(err);
      let url = "data:image/png;base64,";
      url += output.toString("base64");
      cb(null, url);
    });
  };
  exports.renderToBuffer = function renderToBuffer(qrData, options, cb) {
    if (typeof cb === "undefined") {
      cb = options;
      options = undefined;
    }
    const png = exports.render(qrData, options);
    const buffer = [];
    png.on("error", cb);
    png.on("data", function(data) {
      buffer.push(data);
    });
    png.on("end", function() {
      cb(null, Buffer.concat(buffer));
    });
    png.pack();
  };
  exports.renderToFile = function renderToFile(path, qrData, options, cb) {
    if (typeof cb === "undefined") {
      cb = options;
      options = undefined;
    }
    let called = false;
    const done = (...args) => {
      if (called)
        return;
      called = true;
      cb.apply(null, args);
    };
    const stream = fs.createWriteStream(path);
    stream.on("error", done);
    stream.on("close", done);
    exports.renderToFileStream(stream, qrData, options);
  };
  exports.renderToFileStream = function renderToFileStream(stream, qrData, options) {
    const png = exports.render(qrData, options);
    png.pack().pipe(stream);
  };
});

// ../voxloom/node_modules/qrcode/lib/renderer/utf8.js
var require_utf8 = __commonJS(function(exports) {
  var Utils = require_utils2();
  var BLOCK_CHAR = {
    WW: " ",
    WB: "\u2584",
    BB: "\u2588",
    BW: "\u2580"
  };
  var INVERTED_BLOCK_CHAR = {
    BB: " ",
    BW: "\u2584",
    WW: "\u2588",
    WB: "\u2580"
  };
  function getBlockChar(top, bottom, blocks) {
    if (top && bottom)
      return blocks.BB;
    if (top && !bottom)
      return blocks.BW;
    if (!top && bottom)
      return blocks.WB;
    return blocks.WW;
  }
  exports.render = function(qrData, options, cb) {
    const opts = Utils.getOptions(options);
    let blocks = BLOCK_CHAR;
    if (opts.color.dark.hex === "#ffffff" || opts.color.light.hex === "#000000") {
      blocks = INVERTED_BLOCK_CHAR;
    }
    const size = qrData.modules.size;
    const data = qrData.modules.data;
    let output = "";
    let hMargin = Array(size + opts.margin * 2 + 1).join(blocks.WW);
    hMargin = Array(opts.margin / 2 + 1).join(hMargin + `
`);
    const vMargin = Array(opts.margin + 1).join(blocks.WW);
    output += hMargin;
    for (let i = 0;i < size; i += 2) {
      output += vMargin;
      for (let j = 0;j < size; j++) {
        const topModule = data[i * size + j];
        const bottomModule = data[(i + 1) * size + j];
        output += getBlockChar(topModule, bottomModule, blocks);
      }
      output += vMargin + `
`;
    }
    output += hMargin.slice(0, -1);
    if (typeof cb === "function") {
      cb(null, output);
    }
    return output;
  };
  exports.renderToFile = function renderToFile(path, qrData, options, cb) {
    if (typeof cb === "undefined") {
      cb = options;
      options = undefined;
    }
    const fs = __require("fs");
    const utf8 = exports.render(qrData, options);
    fs.writeFile(path, utf8, cb);
  };
});

// ../voxloom/node_modules/qrcode/lib/renderer/terminal/terminal.js
var require_terminal = __commonJS(function(exports) {
  exports.render = function(qrData, options, cb) {
    const size = qrData.modules.size;
    const data = qrData.modules.data;
    const black = "\x1B[40m  \x1B[0m";
    const white = "\x1B[47m  \x1B[0m";
    let output = "";
    const hMargin = Array(size + 3).join(white);
    const vMargin = Array(2).join(white);
    output += hMargin + `
`;
    for (let i = 0;i < size; ++i) {
      output += white;
      for (let j = 0;j < size; j++) {
        output += data[i * size + j] ? black : white;
      }
      output += vMargin + `
`;
    }
    output += hMargin + `
`;
    if (typeof cb === "function") {
      cb(null, output);
    }
    return output;
  };
});

// ../voxloom/node_modules/qrcode/lib/renderer/terminal/terminal-small.js
var require_terminal_small = __commonJS(function(exports) {
  var backgroundWhite = "\x1B[47m";
  var backgroundBlack = "\x1B[40m";
  var foregroundWhite = "\x1B[37m";
  var foregroundBlack = "\x1B[30m";
  var reset = "\x1B[0m";
  var lineSetupNormal = backgroundWhite + foregroundBlack;
  var lineSetupInverse = backgroundBlack + foregroundWhite;
  var createPalette = function(lineSetup, foregroundWhite, foregroundBlack) {
    return {
      "00": reset + " " + lineSetup,
      "01": reset + foregroundWhite + "\u2584" + lineSetup,
      "02": reset + foregroundBlack + "\u2584" + lineSetup,
      10: reset + foregroundWhite + "\u2580" + lineSetup,
      11: " ",
      12: "\u2584",
      20: reset + foregroundBlack + "\u2580" + lineSetup,
      21: "\u2580",
      22: "\u2588"
    };
  };
  var mkCodePixel = function(modules, size, x, y) {
    const sizePlus = size + 1;
    if (x >= sizePlus || y >= sizePlus || y < -1 || x < -1)
      return "0";
    if (x >= size || y >= size || y < 0 || x < 0)
      return "1";
    const idx = y * size + x;
    return modules[idx] ? "2" : "1";
  };
  var mkCode = function(modules, size, x, y) {
    return mkCodePixel(modules, size, x, y) + mkCodePixel(modules, size, x, y + 1);
  };
  exports.render = function(qrData, options, cb) {
    const size = qrData.modules.size;
    const data = qrData.modules.data;
    const inverse = !!(options && options.inverse);
    const lineSetup = options && options.inverse ? lineSetupInverse : lineSetupNormal;
    const white = inverse ? foregroundBlack : foregroundWhite;
    const black = inverse ? foregroundWhite : foregroundBlack;
    const palette = createPalette(lineSetup, white, black);
    const newLine = reset + `
` + lineSetup;
    let output = lineSetup;
    for (let y = -1;y < size + 1; y += 2) {
      for (let x = -1;x < size; x++) {
        output += palette[mkCode(data, size, x, y)];
      }
      output += palette[mkCode(data, size, size, y)] + newLine;
    }
    output += reset;
    if (typeof cb === "function") {
      cb(null, output);
    }
    return output;
  };
});

// ../voxloom/node_modules/qrcode/lib/renderer/terminal.js
var require_terminal2 = __commonJS(function(exports) {
  var big = require_terminal();
  var small = require_terminal_small();
  exports.render = function(qrData, options, cb) {
    if (options && options.small) {
      return small.render(qrData, options, cb);
    }
    return big.render(qrData, options, cb);
  };
});

// ../voxloom/node_modules/qrcode/lib/renderer/svg-tag.js
var require_svg_tag = __commonJS(function(exports) {
  var Utils = require_utils2();
  function getColorAttrib(color, attrib) {
    const alpha = color.a / 255;
    const str = attrib + '="' + color.hex + '"';
    return alpha < 1 ? str + " " + attrib + '-opacity="' + alpha.toFixed(2).slice(1) + '"' : str;
  }
  function svgCmd(cmd, x, y) {
    let str = cmd + x;
    if (typeof y !== "undefined")
      str += " " + y;
    return str;
  }
  function qrToPath(data, size, margin) {
    let path = "";
    let moveBy = 0;
    let newRow = false;
    let lineLength = 0;
    for (let i = 0;i < data.length; i++) {
      const col = Math.floor(i % size);
      const row = Math.floor(i / size);
      if (!col && !newRow)
        newRow = true;
      if (data[i]) {
        lineLength++;
        if (!(i > 0 && col > 0 && data[i - 1])) {
          path += newRow ? svgCmd("M", col + margin, 0.5 + row + margin) : svgCmd("m", moveBy, 0);
          moveBy = 0;
          newRow = false;
        }
        if (!(col + 1 < size && data[i + 1])) {
          path += svgCmd("h", lineLength);
          lineLength = 0;
        }
      } else {
        moveBy++;
      }
    }
    return path;
  }
  exports.render = function render(qrData, options, cb) {
    const opts = Utils.getOptions(options);
    const size = qrData.modules.size;
    const data = qrData.modules.data;
    const qrcodesize = size + opts.margin * 2;
    const bg = !opts.color.light.a ? "" : "<path " + getColorAttrib(opts.color.light, "fill") + ' d="M0 0h' + qrcodesize + "v" + qrcodesize + 'H0z"/>';
    const path = "<path " + getColorAttrib(opts.color.dark, "stroke") + ' d="' + qrToPath(data, size, opts.margin) + '"/>';
    const viewBox = 'viewBox="' + "0 0 " + qrcodesize + " " + qrcodesize + '"';
    const width = !opts.width ? "" : 'width="' + opts.width + '" height="' + opts.width + '" ';
    const svgTag = '<svg xmlns="http://www.w3.org/2000/svg" ' + width + viewBox + ' shape-rendering="crispEdges">' + bg + path + `</svg>
`;
    if (typeof cb === "function") {
      cb(null, svgTag);
    }
    return svgTag;
  };
});

// ../voxloom/node_modules/qrcode/lib/renderer/svg.js
var require_svg = __commonJS(function(exports) {
  var svgTagRenderer = require_svg_tag();
  exports.render = svgTagRenderer.render;
  exports.renderToFile = function renderToFile(path, qrData, options, cb) {
    if (typeof cb === "undefined") {
      cb = options;
      options = undefined;
    }
    const fs = __require("fs");
    const svgTag = exports.render(qrData, options);
    const xmlStr = '<?xml version="1.0" encoding="utf-8"?>' + '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">' + svgTag;
    fs.writeFile(path, xmlStr, cb);
  };
});

// ../voxloom/node_modules/qrcode/lib/renderer/canvas.js
var require_canvas = __commonJS(function(exports) {
  var Utils = require_utils2();
  function clearCanvas(ctx, canvas, size) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!canvas.style)
      canvas.style = {};
    canvas.height = size;
    canvas.width = size;
    canvas.style.height = size + "px";
    canvas.style.width = size + "px";
  }
  function getCanvasElement() {
    try {
      return document.createElement("canvas");
    } catch (e) {
      throw new Error("You need to specify a canvas element");
    }
  }
  exports.render = function render(qrData, canvas, options) {
    let opts = options;
    let canvasEl = canvas;
    if (typeof opts === "undefined" && (!canvas || !canvas.getContext)) {
      opts = canvas;
      canvas = undefined;
    }
    if (!canvas) {
      canvasEl = getCanvasElement();
    }
    opts = Utils.getOptions(opts);
    const size = Utils.getImageWidth(qrData.modules.size, opts);
    const ctx = canvasEl.getContext("2d");
    const image = ctx.createImageData(size, size);
    Utils.qrToImageData(image.data, qrData, opts);
    clearCanvas(ctx, canvasEl, size);
    ctx.putImageData(image, 0, 0);
    return canvasEl;
  };
  exports.renderToDataURL = function renderToDataURL(qrData, canvas, options) {
    let opts = options;
    if (typeof opts === "undefined" && (!canvas || !canvas.getContext)) {
      opts = canvas;
      canvas = undefined;
    }
    if (!opts)
      opts = {};
    const canvasEl = exports.render(qrData, canvas, opts);
    const type = opts.type || "image/png";
    const rendererOpts = opts.rendererOpts || {};
    return canvasEl.toDataURL(type, rendererOpts.quality);
  };
});

// ../voxloom/node_modules/qrcode/lib/browser.js
var require_browser = __commonJS(function(exports) {
  var canPromise = require_can_promise();
  var QRCode = require_qrcode();
  var CanvasRenderer = require_canvas();
  var SvgRenderer = require_svg_tag();
  function renderCanvas(renderFunc, canvas, text, opts, cb) {
    const args = [].slice.call(arguments, 1);
    const argsNum = args.length;
    const isLastArgCb = typeof args[argsNum - 1] === "function";
    if (!isLastArgCb && !canPromise()) {
      throw new Error("Callback required as last argument");
    }
    if (isLastArgCb) {
      if (argsNum < 2) {
        throw new Error("Too few arguments provided");
      }
      if (argsNum === 2) {
        cb = text;
        text = canvas;
        canvas = opts = undefined;
      } else if (argsNum === 3) {
        if (canvas.getContext && typeof cb === "undefined") {
          cb = opts;
          opts = undefined;
        } else {
          cb = opts;
          opts = text;
          text = canvas;
          canvas = undefined;
        }
      }
    } else {
      if (argsNum < 1) {
        throw new Error("Too few arguments provided");
      }
      if (argsNum === 1) {
        text = canvas;
        canvas = opts = undefined;
      } else if (argsNum === 2 && !canvas.getContext) {
        opts = text;
        text = canvas;
        canvas = undefined;
      }
      return new Promise(function(resolve, reject) {
        try {
          const data = QRCode.create(text, opts);
          resolve(renderFunc(data, canvas, opts));
        } catch (e) {
          reject(e);
        }
      });
    }
    try {
      const data = QRCode.create(text, opts);
      cb(null, renderFunc(data, canvas, opts));
    } catch (e) {
      cb(e);
    }
  }
  exports.create = QRCode.create;
  exports.toCanvas = renderCanvas.bind(null, CanvasRenderer.render);
  exports.toDataURL = renderCanvas.bind(null, CanvasRenderer.renderToDataURL);
  exports.toString = renderCanvas.bind(null, function(data, _, opts) {
    return SvgRenderer.render(data, opts);
  });
});

// ../voxloom/sdk/pm-link/helper.ts
import { createInterface } from "readline";
import { isAbsolute } from "path";

// ../voxloom/sdk/pm-link/execution.ts
import { randomUUID as randomUUID2 } from "crypto";

// ../voxloom/sdk/pm-link/ledger.ts
import { Database } from "bun:sqlite";
import { randomUUID } from "crypto";
import { join } from "path";
import { chmodSync as chmodSync2, mkdirSync as mkdirSync2 } from "fs";

// ../voxloom/src/groups/identity.ts
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";

// ../voxloom/src/storage/publish-exclusive.ts
import { closeSync, constants, fsyncSync, linkSync, openSync, writeSync } from "fs";
var FSYNC_UNSUPPORTED_CODES = new Set(["EINVAL", "EOPNOTSUPP", "ENOTSUP", "EROFS", "EBADF"]);
var LINK_UNSUPPORTED_CODES = new Set(["EPERM", "EOPNOTSUPP", "ENOTSUP", "EXDEV", "EINVAL"]);
function bestEffortFsync(fd) {
  try {
    fsyncSync(fd);
  } catch (error) {
    const code = error?.code;
    if (typeof code === "string" && FSYNC_UNSUPPORTED_CODES.has(code))
      return;
    throw error;
  }
}
function publishFileExclusive(temporaryPath, targetPath, content, mode = 384) {
  try {
    linkSync(temporaryPath, targetPath);
    return true;
  } catch (error) {
    const code = error?.code;
    if (code === "EEXIST")
      return false;
    if (typeof code !== "string" || !LINK_UNSUPPORTED_CODES.has(code))
      throw error;
    try {
      const fd = openSync(targetPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
      try {
        if (typeof content === "string")
          writeSync(fd, content, null, "utf8");
        else {
          let offset = 0;
          while (offset < content.byteLength)
            offset += writeSync(fd, content, offset, content.byteLength - offset);
        }
        bestEffortFsync(fd);
      } finally {
        closeSync(fd);
      }
      return true;
    } catch (fallbackError) {
      if (fallbackError?.code === "EEXIST")
        return false;
      throw fallbackError;
    }
  }
}

// ../voxloom/src/groups/identity.ts
import { dirname } from "path";
var ENGINE_ID_PATTERN = /^eng_[A-Za-z0-9_-]{22}$/u;
var KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
var SIG_PATTERN = /^[A-Za-z0-9_-]{86}$/u;
function fingerprintOf(publicKey) {
  const hex = createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("hex").slice(0, 16);
  return hex.match(/.{4}/gu).join("-");
}
var publicKeyObject = (publicKey) => createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
var isEngineId = (value) => typeof value === "string" && ENGINE_ID_PATTERN.test(value);
var isPublicKey = (value) => typeof value === "string" && KEY_PATTERN.test(value);
function verifySignature(publicKey, message, signature) {
  if (!isPublicKey(publicKey) || typeof signature !== "string" || !SIG_PATTERN.test(signature))
    return false;
  try {
    return verify(null, Buffer.from(message, "utf8"), publicKeyObject(publicKey), Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}
function identityOf(id, privateKey, publicKey) {
  return { id, publicKey, fingerprint: fingerprintOf(publicKey), sign: (message) => sign(null, Buffer.from(message, "utf8"), privateKey).toString("base64url") };
}
function loadEngineIdentity(file) {
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true, mode: 448 });
    const pair = generateKeyPairSync("ed25519");
    const document2 = { v: 1, id: `eng_${randomBytes(16).toString("base64url")}`, privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), publicKey: String(pair.publicKey.export({ format: "jwk" }).x) };
    const temp = `${file}.${process.pid}.tmp`;
    const serialized = JSON.stringify(document2);
    writeFileSync(temp, serialized, { mode: 384 });
    try {
      publishFileExclusive(temp, file, serialized, 384);
    } catch {}
    try {
      unlinkSync(temp);
    } catch {}
  }
  try {
    chmodSync(file, 384);
  } catch {}
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (parsed.v !== 1 || !isEngineId(parsed.id) || !isPublicKey(parsed.publicKey) || typeof parsed.privateKey !== "string")
    throw new Error(`The engine key file ${file} is not valid.`);
  const privateKey = createPrivateKey({ key: Buffer.from(parsed.privateKey, "base64"), format: "der", type: "pkcs8" });
  const derived = String(createPublicKey(privateKey).export({ format: "jwk" }).x);
  if (derived !== parsed.publicKey)
    throw new Error(`The engine key file ${file} does not match its public key.`);
  return identityOf(parsed.id, privateKey, parsed.publicKey);
}
function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value))
      throw new Error("canonicalJson: a number must be finite");
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value))
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  const record = value;
  return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}
var sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");
var LINK_AUTH_WINDOW_MS = 5 * 60000;

// ../voxloom/src/p2p/crypto.ts
import {
  createCipheriv,
  createDecipheriv,
  createPublicKey as createPublicKey2,
  diffieHellman,
  generateKeyPairSync as generateKeyPairSync2,
  hkdfSync,
  randomBytes as randomBytes2
} from "crypto";
import { isIP as isIP2 } from "net";

// ../voxloom/src/accounts/personal-tools/net-policy.ts
import { isIP } from "net";
var LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
function v4(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4)
    return null;
  const out = parts.map((part) => /^\d{1,3}$/.test(part) ? Number(part) : NaN);
  return out.some((n) => !Number.isInteger(n) || n < 0 || n > 255) ? null : out;
}
function normalizeV6(ip) {
  const bare = ip.replace(/^\[|\]$/g, "").toLowerCase();
  const zone = bare.indexOf("%");
  return zone === -1 ? bare : bare.slice(0, zone);
}
function isDisallowedSpecialAddress(ip) {
  const bare = ip.replace(/^\[|\]$/g, "");
  const kind = isIP(bare);
  if (kind === 4) {
    const p = v4(bare);
    if (p === null)
      return true;
    const [a, b, c] = p;
    return a === 0 || a === 169 && b === 254 || a >= 224 || a === 192 && b === 0 && (c === 0 || c === 2) || a === 198 && b === 51 && c === 100 || a === 203 && b === 0 && c === 113;
  }
  if (kind !== 6)
    return true;
  const n = normalizeV6(ip);
  if (n.startsWith("::ffff:")) {
    const mapped = n.slice(7);
    return isIP(mapped) === 4 ? isDisallowedSpecialAddress(mapped) : true;
  }
  if (n === "::")
    return true;
  const head = Number.parseInt(n.split(":")[0] || "0", 16);
  if (Number.isNaN(head))
    return true;
  if ((head & 65472) === 65152 || (head & 65472) === 65216 || (head & 65280) === 65280)
    return true;
  if (head === 8193 && (n.split(":")[1] || "") === "db8")
    return true;
  return false;
}

// ../voxloom/src/accounts/personal-tools/a2a-tls.ts
import { createHash as createHash2, X509Certificate } from "crypto";
function normalizeCertPin(raw) {
  const normalized = raw.trim().toLowerCase().replace(/:/g, "");
  return /^[0-9a-f]{64}$/u.test(normalized) ? normalized : null;
}
function certSha256Hex(der) {
  return createHash2("sha256").update(der).digest("hex");
}
function verifyPinnedCertificate(rawDer, expectedPin, now = Date.now()) {
  if (rawDer === undefined || rawDer.byteLength === 0)
    return { ok: false, reason: "missing_cert" };
  let x509;
  try {
    x509 = new X509Certificate(rawDer);
  } catch {
    return { ok: false, reason: "missing_cert" };
  }
  const validFrom = Date.parse(x509.validFrom);
  const validTo = Date.parse(x509.validTo);
  if (!Number.isFinite(validFrom) || !Number.isFinite(validTo) || now < validFrom || now > validTo) {
    return { ok: false, reason: "cert_expired" };
  }
  const actualPin = certSha256Hex(rawDer);
  return actualPin === expectedPin ? { ok: true } : { ok: false, reason: "pin_mismatch" };
}

// ../voxloom/src/p2p/crypto.ts
var P2P_ORIGIN_PREFIX = "vxp2p://";
var P2P_AUTH_WINDOW_MS = 5 * 60000;
var P2P_MAX_FRAME_BYTES = 512 * 1024;
var P2P_STREAM_CHUNK_BYTES = 128 * 1024;
var P2P_STREAM_ID_PATTERN = /^[A-Za-z0-9_-]{16,48}$/u;
function p2pOriginOf(engineId) {
  if (!isEngineId(engineId))
    throw new Error("Invalid engineId for vxp2p origin.");
  return `${P2P_ORIGIN_PREFIX}${engineId}`;
}
function normalizeRelayUrl(raw) {
  if (typeof raw !== "string")
    return null;
  const trimmed = raw.trim().replace(/\/+$/u, "");
  if (trimmed === "" || trimmed.length > 512)
    return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "")
    return null;
  if (parsed.pathname !== "" && parsed.pathname !== "/")
    return null;
  const bareHost = parsed.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
  if (bareHost === "")
    return null;
  if (isIP2(bareHost) !== 0 && isDisallowedSpecialAddress(bareHost))
    return null;
  if (parsed.protocol === "https:" || parsed.protocol === "wss:") {
    return `https://${parsed.host}`;
  }
  if (parsed.protocol === "http:" || parsed.protocol === "ws:") {
    return `http://${parsed.host}`;
  }
  return null;
}
function relayWsUrl(relayOrigin) {
  const normalized = normalizeRelayUrl(relayOrigin);
  if (normalized === null)
    throw new Error("Invalid relay URL.");
  const wsOrigin = normalized.startsWith("https://") ? `wss://${normalized.slice("https://".length)}` : `ws://${normalized.slice("http://".length)}`;
  return `${wsOrigin}/relay/v1/connect`;
}
function normalizeRelayCertPin(raw) {
  if (raw === undefined || raw === null || raw === "")
    return;
  if (typeof raw !== "string")
    return;
  return normalizeCertPin(raw) ?? undefined;
}
var relayRegisterPayload = (input) => ["voxloom.p2p-relay.register.v1", input.challenge, input.engineId, String(input.at)].join(`
`);
var signRelayRegister = (identity, challenge, at) => identity.sign(relayRegisterPayload({ challenge, engineId: identity.id, at }));
var X25519_PUB_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
var isX25519PublicKey = (value) => typeof value === "string" && X25519_PUB_PATTERN.test(value);
var newStreamId = () => `st_${randomBytes2(16).toString("base64url")}`;
function generateEphemeralX25519() {
  const pair = generateKeyPairSync2("x25519");
  const x = pair.publicKey.export({ format: "jwk" }).x;
  if (typeof x !== "string" || !X25519_PUB_PATTERN.test(x))
    throw new Error("Failed to export X25519 public key.");
  return { privateKey: pair.privateKey, publicKey: x };
}
var tunnelOpenPayload = (input) => ["voxloom.p2p.open.v1", input.streamId, input.fromEngineId, input.toEngineId, input.ephPub, String(input.at)].join(`
`);
var signTunnelOpen = (identity, input) => identity.sign(tunnelOpenPayload({ streamId: input.streamId, fromEngineId: identity.id, toEngineId: input.toEngineId, ephPub: input.ephPub, at: input.at }));
var verifyTunnelOpen = (publicKey, input, signature) => verifySignature(publicKey, tunnelOpenPayload(input), signature);
var tunnelAcceptPayload = (input) => ["voxloom.p2p.accept.v1", input.streamId, input.fromEngineId, input.toEngineId, input.fromEphPub, input.toEphPub].join(`
`);
var signTunnelAccept = (identity, input) => identity.sign(tunnelAcceptPayload({ streamId: input.streamId, fromEngineId: input.fromEngineId, toEngineId: identity.id, fromEphPub: input.fromEphPub, toEphPub: input.toEphPub }));
var verifyTunnelAccept = (publicKey, input, signature) => verifySignature(publicKey, tunnelAcceptPayload(input), signature);
function deriveTunnelKeys(myPrivateKey, peerEphPub, context) {
  if (!isX25519PublicKey(peerEphPub))
    throw new Error("Invalid peer X25519 public key.");
  const peerKey = createPublicKey2({ key: { kty: "OKP", crv: "X25519", x: peerEphPub }, format: "jwk" });
  const shared = diffieHellman({ privateKey: myPrivateKey, publicKey: peerKey });
  if (shared.every((byte) => byte === 0))
    throw new Error("Degenerate X25519 shared secret.");
  const derived = Buffer.from(hkdfSync("sha256", shared, Buffer.from(context.streamId, "utf8"), Buffer.from(`voxloom.p2p.keys.v1
${context.initiatorEngineId}
${context.responderEngineId}`, "utf8"), 64));
  return { i2r: derived.subarray(0, 32), r2i: derived.subarray(32, 64) };
}
var TUNNEL_FRAME = {
  reqHead: 1,
  reqBody: 2,
  reqEnd: 3,
  resHead: 10,
  resBody: 11,
  resEnd: 12
};
function nonceFor(dir, seq) {
  if (!Number.isSafeInteger(seq) || seq < 0)
    throw new Error("Invalid frame sequence.");
  const iv = Buffer.alloc(12);
  iv[0] = dir;
  iv.writeBigUInt64BE(BigInt(seq), 4);
  return iv;
}
var aadFor = (streamId, dir, seq, kind) => Buffer.from(`voxloom.p2p.frame.v1:${streamId}:${dir}:${seq}:${kind}`, "utf8");
function encryptTunnelFrame(key, dir, seq, streamId, kind, plaintext) {
  const cipher = createCipheriv("aes-256-gcm", key, nonceFor(dir, seq));
  cipher.setAAD(aadFor(streamId, dir, seq, kind));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([encrypted, tag]).toString("base64");
}
function decryptTunnelFrame(key, dir, seq, streamId, kind, encoded) {
  const raw = Buffer.from(encoded, "base64");
  if (raw.byteLength < 16)
    throw new Error("Truncated ciphertext frame.");
  const body = raw.subarray(0, raw.byteLength - 16);
  const tag = raw.subarray(raw.byteLength - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, nonceFor(dir, seq));
  decipher.setAAD(aadFor(streamId, dir, seq, kind));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

// ../voxloom/sdk/pm-link/contracts.ts
var WORK_NETWORK = Object.freeze({ mode: "custom", url: "https://30.21.200.104:27443", certPin: "acd5aab0bcaee246a070a08380a4eb69e1f1f5f69eaa6fb4d3b057d75d881e8a" });

// ../voxloom/sdk/pm-link/work-certificate.ts
var WORK_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIERjCCAq6gAwIBAgIUG1nvJwtOM+NklYlqysH3+l6I88gwDQYJKoZIhvcNAQEL
BQAwJDEiMCAGA1UEAwwZc2gwMWctc3d1MzQuZW5nLnQtaGVhZC5jbjAeFw0yNjEy
MjcwOTI1MTlaFw0yNzEyMjcwOTI1MTlaMCQxIjAgBgNVBAMMGXNoMDFnLXN3dTM0
LmVuZy50LWhlYWQuY24wggGiMA0GCSqGSIb3DQEBAQUAA4IBjwAwggGKAoIBgQDE
B1UH2IT7rcI+LxCyUgC4wtMPy92LL38A0hOHHcSGkuMD17XgMu65kvJFwxBFyurh
GvZ2PAjZpUaK/SnHCfQgE2keB3oxUlTYOeMnqxbEJfFyWGISpmKT8GGrdBHU/03r
8k5K5wXFIzuoV9xZp4NfMzWxr1Jdf1ruB7EDJmHISpZk/30352FV5M83KkMTiEs2
5T3O+ByNpkGv561Po8J151bXRp8eKMxMGKDGaZB4iYAgMD3mPTI+RXMGzxbOJfaf
plb7N5Yh1toVB941ynHuT+5hlrwd3QnSaALqTvcvKSoBOEOZuvDF7N1iCr7NMz+n
Bx8LYczABcOIMLRzv1UqXI/6d8jSHvUQpZSyxssBiL39J7RV3k4ullZ6Nk6hhwJA
VnVzpphV05WeHjiYfyhEj3QMDFyDsuKbAzVZ0oUKv+CF+FM0xzcm9spDe9iEEmmf
P90aey/ka5hdqR5CbCCl7XsyBu+RPs/1szSDTRsf1QghIIK9Ha7f04tUp6VoXkcC
AwEAAaNwMG4wDAYDVR0TAQH/BAIwADATBgNVHSUEDDAKBggrBgEFBQcDATAqBgNV
HREEIzAhhwQeFchoghlzaDAxZy1zd3UzNC5lbmcudC1oZWFkLmNuMB0GA1UdDgQW
BBRdhQ1woYjOZlhHjBQCMbAP9RmRbjANBgkqhkiG9w0BAQsFAAOCAYEAbFZ3/sbR
6GRbNNHKJG4r5wnKWiELmFD/2RCqaNxM6HaX4gI+b0Rqh82OKzhg4IKbIeLT/cBQ
V56jI7E1x5tziqAAHioVd5H/U55vinVbLUkfBiWXhgEi5yPXFrachhBv87LHk0Eg
zYu8KUpzTVmg/ZZk6gDZrQPTp98gsNZq2TUyWqI7C1Y3HfePoTu5MWXlmd/Sy6An
3+7excsIMiwWqinu14+gWktTVCR7pJJpjzI+Qpl89B2raEmyRUah9FnGj16A2njY
drZiDbOfqXkuZdBGufRXaSW8WSjxYoqMawMZLpQEj+A4vvaaYoIGev4Y0WGCpzCX
Nm8IyRfZAHyOXkI+Yf0cI1ov+2XnoS3fwcB5iuEV4CouBcUtFBu+uk9Ixv9ItxPf
fmeSb1y+uWROGh3jBhsQAJegZ+eUWCMLWFerjLoHvzcyYhcwmkImPR+GPPTP74sz
HYs7alKh8AqhWqERfCKKbXueac3yWnHXQBCnS0pWKotDv7H49132Afhj
-----END CERTIFICATE-----
`;

// ../voxloom/sdk/pm-link/policy.ts
import tls from "tls";
import { createHash as createHash3 } from "crypto";
var OFFICIAL = "https://voxloom.cloud.run";
var OFFICIAL_READINESS_PATH = "/relay/v1/readiness";
var OFFICIAL_READINESS = Object.freeze({ ready: true, protocol: "voxloom.pm-relay.v1", admission: "signed-members.v1" });
var OFFICIAL_PROBE_INTERVAL_MS = 5 * 60000;
async function workReady(signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    let settled = false;
    const socket = tls.connect({ host: "30.21.200.104", port: 27443, ca: WORK_CERTIFICATE, rejectUnauthorized: true });
    const finish = (ready) => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
      socket.destroy();
      resolve(ready);
    };
    const aborted = () => finish(false);
    const timer = setTimeout(() => finish(false), 1500);
    signal?.addEventListener("abort", aborted, { once: true });
    socket.once("error", () => finish(false));
    socket.once("secureConnect", () => {
      const raw = socket.getPeerCertificate(true)?.raw;
      if (!raw || createHash3("sha256").update(raw).digest("hex") !== WORK_NETWORK.certPin) {
        finish(false);
        return;
      }
      socket.write(`GET /relay/v1/health HTTP/1.1\r
Host: 30.21.200.104:27443\r
Connection: close\r
\r
`);
    });
    let header = "";
    socket.on("data", (chunk) => {
      header += chunk.toString("latin1");
      if (header.length > 4096) {
        finish(false);
        return;
      }
      const end = header.indexOf(`\r
`);
      if (end >= 0)
        finish(/^HTTP\/1\.[01] 200(?: |$)/.test(header.slice(0, end)));
    });
    socket.once("close", () => finish(false));
  });
}
async function officialReady(fetcher = (url, init) => fetch(url, init), signal) {
  try {
    const response = await fetcher(OFFICIAL + OFFICIAL_READINESS_PATH, { method: "GET", redirect: "error", credentials: "omit", headers: { "cache-control": "no-store" }, ...signal ? { signal } : {} });
    if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "") || !response.body) {
      await response.body?.cancel();
      return false;
    }
    const reader = response.body.getReader(), chunks = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done)
        break;
      size += value.byteLength;
      if (size > 4096) {
        await reader.cancel();
        return false;
      }
      chunks.push(value);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    const record = value;
    return Object.keys(record).length === 3 && record.ready === true && record.protocol === OFFICIAL_READINESS.protocol && record.admission === OFFICIAL_READINESS.admission;
  } catch {
    return false;
  }
}
function validateNetwork(value) {
  if (value.mode === "off" || value.mode === "official" || value.mode === "auto")
    return { mode: value.mode };
  if (value.mode !== "custom" || typeof value.url !== "string")
    throw new Error("invalid_network");
  const url = normalizeRelayUrl(value.url);
  if (!url || new URL(url).hostname.replace(/\.$/, "") === new URL(OFFICIAL).hostname)
    throw new Error("invalid_custom_relay");
  const certPin = normalizeRelayCertPin(value.certPin);
  if (value.certPin !== undefined && (!certPin || !url.startsWith("https://")))
    throw new Error("invalid_pin");
  return { mode: "custom", url, ...certPin ? { certPin } : {} };
}
function initialNetwork(old) {
  if (old === undefined)
    return { mode: "auto" };
  if (old.enabled !== true || !old.url)
    return { mode: "off" };
  try {
    if (normalizeRelayUrl(old.url) === OFFICIAL && old.certPin === undefined)
      return { mode: "official" };
    return validateNetwork({ ...old, mode: "custom", url: old.url });
  } catch {
    return { mode: "off" };
  }
}

// ../voxloom/sdk/pm-link/ledger.ts
var terminal = (s) => ["completed", "failed", "cancelled", "rejected"].includes(s);
function check(test, reason = "invalid_request") {
  if (!test)
    throw new Error(reason);
}
function stringValue(value, max = 4096) {
  check(typeof value === "string" && value.trim() && value.length <= max && !value.includes("\x00"));
  return value;
}
function id(value) {
  check(typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value));
  return value;
}
function validateRoute(role, route) {
  if (role === "flybots")
    check(route === "flybots:inbox", "route_mismatch");
  else {
    const { namespace, workspace, session } = JSON.parse(stringValue(route, 8192));
    check(stringValue(namespace, 512) && stringValue(workspace).startsWith("/") && stringValue(session, 512) && JSON.stringify({ namespace, workspace, session }) === route, "route_mismatch");
  }
  return route;
}

class Ledger {
  home;
  role;
  db;
  identity;
  agentId;
  constructor(home, role, old) {
    this.home = home;
    this.role = role;
    check(role === "aerie" || role === "flybots");
    mkdirSync2(home, { recursive: true, mode: 448 });
    chmodSync2(home, 448);
    this.identity = loadEngineIdentity(join(home, "instance-key"));
    const path = join(home, "pm.sqlite");
    this.db = new Database(path, { create: true });
    chmodSync2(path, 384);
    this.db.exec("PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;" + "CREATE TABLE IF NOT EXISTS records(kind TEXT, k TEXT, value TEXT NOT NULL, PRIMARY KEY(kind,k));" + "CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY, at INTEGER, event TEXT, subject TEXT, revision INTEGER, routeHash TEXT)");
    this.agentId = this.atomic(() => {
      const { id: engineId, publicKey } = this.identity;
      const previous = this.get("instance");
      if (previous) {
        check(previous.engineId === engineId && previous.publicKey === publicKey && previous.role === role, "identity_mismatch");
        if (old === undefined && this.get("network")?.mode === "official" && !this.get("officialEnabled"))
          this.put("network", { mode: "auto" });
        return previous.agentId;
      }
      const agentId = "pm_" + randomUUID();
      this.put("instance", { agentId, engineId, publicKey, role });
      const network = initialNetwork(old);
      this.put("network", network);
      if (old !== undefined && network.mode === "official")
        this.put("officialEnabled", { enabled: true });
      return agentId;
    });
  }
  atomic(fn) {
    return this.db.transaction(fn).immediate();
  }
  get(kind, key = "-") {
    const row = this.db.query("SELECT value FROM records WHERE kind=? AND k=?").get(kind, key);
    return row ? JSON.parse(row.value) : null;
  }
  all(kind) {
    return this.db.query("SELECT value FROM records WHERE kind=? ORDER BY rowid DESC").all(kind).map((row) => JSON.parse(row.value));
  }
  put(kind, value, key = "-") {
    this.db.run("INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,k) DO UPDATE SET value=excluded.value", [kind, key, JSON.stringify(value)]);
  }
  drop(kind, key = "-") {
    this.db.run("DELETE FROM records WHERE kind=? AND k=?", [kind, key]);
  }
  log(event, subject, rev = 0, route = "") {
    this.db.run("INSERT INTO audit(at,event,subject,revision,routeHash) VALUES(?,?,?,?,?)", [Date.now(), event, subject, rev, route ? sha256Hex(route) : ""]);
  }
  save(task, event) {
    check(task.messages.length <= 128, "history_limit");
    this.put("tasks", task, task.id);
    this.log(event, task.id, task.revision, task.route);
  }
  bound(route) {
    const binding = this.get("binding");
    check(binding && binding.route === validateRoute(this.role, route), "route_mismatch");
    return binding;
  }
  revoke(link) {
    link.state = "revoked";
    link.grantVersion = (link.grantVersion ?? 0) + 1;
    delete link.proof;
    this.put("links", link, link.id);
    this.log("revoked", link.id);
    for (const work of this.all("tasks")) {
      if (work.contactId !== link.id || terminal(work.state))
        continue;
      work.state = "cancelled";
      delete work.pending;
      delete work.cancel;
      work.revision++;
      this.save(work, "access_revoked");
    }
  }
  receipt(link, message) {
    const seen = this.get("receipts", link.id + "/" + message.messageId);
    if (!seen)
      return null;
    check(seen.digest === sha256Hex(canonicalJson(message)), "message_conflict");
    const work = this.get("tasks", seen.taskId);
    check(work && work.contactId === link.id, "invalid_receipt");
    return work;
  }
  record(link, message, work) {
    this.put("receipts", { digest: sha256Hex(canonicalJson(message)), taskId: work.id }, link.id + "/" + message.messageId);
  }
}

// ../voxloom/sdk/pm-link/execution.ts
function authorize(db, grant) {
  check(db.role === "aerie", "not_authorized");
  const binding = db.bound(grant.route);
  const link = db.get("links", id(grant.contactId));
  check(link && link.direction === "in" && link.agentId === binding.agentId && link.fingerprint === grant.fingerprint && !link.ceiling && (link.state === "active" || link.state === "pending" && link.expires > Date.now()), "not_authorized");
  check(grant.ceiling === "request_approval" || grant.ceiling === "full_access", "invalid_policy");
  link.ceiling = grant.ceiling;
  link.grantVersion = (link.grantVersion ?? 0) + 1;
  link.state = "active";
  db.put("links", link, link.id);
  db.log("delegate_" + grant.ceiling, link.id, 0, grant.route);
}
function stop(db, cmd) {
  db.bound(cmd.route);
  const work = db.get("tasks", id(cmd.taskId));
  check(work?.execution && work.direction === "in" && work.route === cmd.route && !terminal(work.state) && work.revision === cmd.revision, "stale_decision");
  work.revision++;
  work.state = "cancelled";
  db.save(work, "owner_stop");
}
function jobFor(db, taskId) {
  if (db.role !== "aerie")
    return;
  const entry = db.get("executions", taskId);
  const task = entry && db.get("tasks", taskId);
  const msg = task?.messages[0];
  const link = task && db.get("links", task.contactId);
  if (!entry || !task?.execution || !task.route || !link || link.direction !== "in" || task.direction !== "in" || msg?.author !== "requester" || entry.taskId !== task.id)
    return;
  const binding = db.get("binding");
  const cancel = terminal(task.state) || link.state !== "active" || link.ceiling !== entry.ceiling || binding?.route !== task.route || binding.agentId !== link.agentId;
  return {
    route: task.route,
    taskId,
    messageId: msg.messageId,
    contextId: task.contextId,
    contactId: link.id,
    fingerprint: link.fingerprint,
    text: msg.text,
    ceiling: entry.ceiling,
    cancel,
    grantVersion: link.grantVersion ?? 1
  };
}
function jobs(db) {
  return db.all("executions").reverse().flatMap((row) => jobFor(db, row.taskId) ?? []);
}
var progress = {
  working: "The PM is working on your request.",
  approval: "Waiting for tool approval on the owner\u2019s Mac.",
  question: "Waiting for an answer on the owner\u2019s Mac.",
  failed: "The PM could not complete this task. The owner can review it in Aerie.",
  cancelled: "The PM stopped this task."
};
function publicAnswer(text) {
  if (typeof text !== "string")
    return "";
  return text.replace(/\0/g, "").trim().replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, "[private key removed]").replace(/\b(Bearer\s+|(?:password|token|api[_-]?key|secret)\s*[:=]\s*["']?)[^\s"']+/gi, "$1[redacted]").replace(/\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_[\w]{20,}|fly\.pm\.v1\.[\w-]+)/g, "[redacted]");
}
function settle(db, taskId, result) {
  db.atomic(() => {
    const job = jobFor(db, taskId);
    if (!job)
      return;
    const task = db.get("tasks", taskId);
    if (job.cancel && result.state !== "cancelled")
      return;
    const previous = task.execution;
    let state = result.state;
    check(["working", "approval", "question", "completed", "failed", "cancelled"].includes(state));
    const answer = state === "completed" ? publicAnswer(result.text) : "";
    if (state === "completed" && !answer)
      state = "failed";
    const sessionId = result.sessionId ?? previous.sessionId;
    const runId = result.runId ?? previous.runId;
    if (sessionId)
      check(!previous.sessionId || previous.sessionId === sessionId, "session_mismatch");
    if (previous.state === state && previous.runId === runId && previous.sessionId === sessionId)
      return;
    task.execution = { state, ...sessionId ? { sessionId } : {}, ...runId ? { runId } : {} };
    task.state = state === "completed" || state === "failed" || state === "cancelled" ? state : "working";
    if (terminal(task.state))
      db.drop("executions", task.id);
    if (!job.cancel && state !== previous.state) {
      const append = (text) => task.messages.push({ messageId: randomUUID2(), author: "owner", text: stringValue(text) });
      if (state === "completed") {
        let remaining = answer;
        while (remaining && task.messages.length < 127) {
          const cut = /[\uD800-\uDBFF]/.test(remaining[4095] ?? "") ? 4095 : 4096;
          const part = remaining.slice(0, cut);
          if (part.trim())
            append(part);
          remaining = remaining.slice(cut);
        }
        if (remaining.trim())
          append("The answer is too long for this conversation. Ask the PM for a shorter version.");
      } else if (terminal(task.state) || task.messages.length < 96)
        append(progress[state]);
    }
    task.revision++;
    db.save(task, "pm_" + state);
  });
}

// ../voxloom/node_modules/qrcode/lib/server.js
var canPromise = require_can_promise();
var QRCode = require_qrcode();
var PngRenderer = require_png2();
var Utf8Renderer = require_utf8();
var TerminalRenderer = require_terminal2();
var SvgRenderer = require_svg();
function checkParams(text, opts, cb) {
  if (typeof text === "undefined") {
    throw new Error("String required as first argument");
  }
  if (typeof cb === "undefined") {
    cb = opts;
    opts = {};
  }
  if (typeof cb !== "function") {
    if (!canPromise()) {
      throw new Error("Callback required as last argument");
    } else {
      opts = cb || {};
      cb = null;
    }
  }
  return {
    opts,
    cb
  };
}
function getRendererFromType(type) {
  switch (type) {
    case "svg":
      return SvgRenderer;
    case "txt":
    case "utf8":
      return Utf8Renderer;
    case "png":
    case "image/png":
    default:
      return PngRenderer;
  }
}
function render(renderFunc, text, params) {
  if (!params.cb) {
    return new Promise(function(resolve, reject) {
      try {
        const data = QRCode.create(text, params.opts);
        return renderFunc(data, params.opts, function(err, data) {
          return err ? reject(err) : resolve(data);
        });
      } catch (e) {
        reject(e);
      }
    });
  }
  try {
    const data = QRCode.create(text, params.opts);
    return renderFunc(data, params.opts, params.cb);
  } catch (e) {
    params.cb(e);
  }
}
var $toCanvas = require_browser().toCanvas;
var $toDataURL = function toDataURL(text, opts, cb) {
  const params = checkParams(text, opts, cb);
  const renderer = getRendererFromType(params.opts.type);
  return render(renderer.renderToDataURL, text, params);
};

// ../voxloom/sdk/pm-link/engine.ts
import { randomUUID as randomUUID4 } from "crypto";

// ../voxloom/src/p2p/relay-client.ts
import tls2 from "tls";
import { X509Certificate as X509Certificate2 } from "crypto";
import { isIP as isIP3 } from "net";
var DEFAULT_CONNECT_TIMEOUT_MS = 1e4;
var DEFAULT_HANDSHAKE_TIMEOUT_MS = 15000;
var DEFAULT_HEARTBEAT_MS = 25000;
var DEFAULT_MAX_REQUEST_BYTES = 16 * 1024 * 1024;
var BACKOFF_MS = [250, 500, 1000, 2000, 5000, 1e4];
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
async function verifyRelayTlsPin(relayOrigin, certPin, timeoutMs) {
  const expected = normalizeCertPin(certPin);
  if (expected === null)
    throw new Error("invalid_relay_cert_pin");
  const parsed = new URL(relayOrigin);
  if (parsed.protocol !== "https:")
    return;
  const bareHost = parsed.hostname.replace(/^\[|\]$/gu, "");
  const port = parsed.port ? Number(parsed.port) : 443;
  await new Promise((resolve, reject) => {
    const socket = tls2.connect({
      host: bareHost,
      port,
      rejectUnauthorized: false,
      ...isIP3(bareHost) === 0 ? { servername: bareHost } : {}
    });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("relay_tls_timeout"));
    }, timeoutMs);
    const done = (error) => {
      clearTimeout(timer);
      socket.destroy();
      if (error)
        reject(error);
      else
        resolve();
    };
    socket.once("error", (err) => done(err));
    socket.once("secureConnect", () => {
      const peer = socket.getPeerCertificate(true);
      const checked = verifyPinnedCertificate(peer?.raw, expected);
      if (!checked.ok) {
        done(new Error(`relay_tls_${checked.reason}`));
        return;
      }
      done();
    });
  });
}
async function readBodyChunks(body) {
  if (body === undefined || body === null)
    return [];
  if (typeof body === "string") {
    const buf = Buffer.from(body, "utf8");
    return sliceChunks(buf);
  }
  if (body instanceof Uint8Array)
    return sliceChunks(Buffer.from(body.buffer, body.byteOffset, body.byteLength));
  if (body instanceof ArrayBuffer)
    return sliceChunks(Buffer.from(body));
  if (ArrayBuffer.isView(body))
    return sliceChunks(Buffer.from(body.buffer, body.byteOffset, body.byteLength));
  if (body instanceof ReadableStream) {
    const reader = body.getReader();
    const out = [];
    for (;; ) {
      const next = await reader.read();
      if (next.done)
        break;
      out.push(...sliceChunks(Buffer.from(next.value)));
    }
    return out;
  }
  return sliceChunks(Buffer.from(await new Response(body).arrayBuffer()));
}
function sliceChunks(buf) {
  if (buf.byteLength === 0)
    return [];
  const out = [];
  for (let offset = 0;offset < buf.byteLength; offset += P2P_STREAM_CHUNK_BYTES) {
    out.push(buf.subarray(offset, Math.min(buf.byteLength, offset + P2P_STREAM_CHUNK_BYTES)));
  }
  return out;
}

class P2pRelayClient {
  #identity;
  #relayUrl;
  #dialUrl;
  #certPin;
  #trustedLeafPem;
  #now;
  #connectTimeoutMs;
  #handshakeTimeoutMs;
  #heartbeatMs;
  #maxRequestBytes;
  #invoker;
  #handler;
  #ws = null;
  #registered = false;
  #closed = false;
  #started = false;
  #attempt = 0;
  #reconnectTimer = null;
  #heartbeatTimer = null;
  #waiters = [];
  #outbound = new Map;
  #inbound = new Map;
  constructor(options) {
    const normalized = normalizeRelayUrl(options.relayUrl);
    if (normalized === null)
      throw new Error("Invalid P2P relay URL.");
    this.#identity = options.identity;
    this.#relayUrl = normalized;
    this.#dialUrl = options.dialUrl ?? normalized;
    this.#certPin = normalizeRelayCertPin(options.certPin);
    this.#trustedLeafPem = options.trustedLeafPem;
    if (this.#trustedLeafPem) {
      if (!this.#certPin || !verifyPinnedCertificate(new X509Certificate2(this.#trustedLeafPem).raw, this.#certPin).ok || this.#dialUrl !== normalized)
        throw new Error("invalid_trusted_relay_leaf");
    }
    this.#handler = options.handler ?? null;
    this.#now = options.now ?? Date.now;
    this.#connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.#handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    this.#heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.#maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
    this.#invoker = options.privateInvoker;
    if (this.#invoker && (normalized !== this.#invoker.origin || this.#dialUrl !== normalized || !/^https:\/\/[a-z0-9.-]+\.run\.app$/.test(normalized) || this.#certPin !== undefined)) {
      throw new Error("invalid_private_invoker_origin");
    }
  }
  get relayUrl() {
    return this.#relayUrl;
  }
  get certPin() {
    return this.#certPin;
  }
  get connected() {
    return this.#registered && this.#ws !== null && this.#ws.readyState === WebSocket.OPEN;
  }
  setHandler(handler) {
    this.#handler = handler;
  }
  start() {
    if (this.#started || this.#closed)
      return;
    this.#started = true;
    this.#connect();
  }
  async waitConnected(timeoutMs = this.#connectTimeoutMs) {
    if (this.connected)
      return;
    if (this.#closed)
      throw new Error("p2p_relay_closed");
    if (!this.#started)
      this.start();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiters = this.#waiters.filter((w) => w.timer !== timer);
        reject(new Error("p2p_relay_connect_timeout"));
      }, timeoutMs);
      timer.unref?.();
      this.#waiters.push({ resolve, reject, timer });
    });
  }
  close() {
    if (this.#closed)
      return;
    this.#closed = true;
    this.#registered = false;
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    if (this.#heartbeatTimer !== null) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = null;
    }
    for (const waiter of this.#waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("p2p_relay_closed"));
    }
    this.#failAllStreams(new Error("p2p_relay_closed"));
    if (this.#ws !== null) {
      try {
        this.#ws.close(1000, "client_closed");
      } catch {}
      this.#ws = null;
    }
  }
  #send(payload) {
    if (this.#ws === null || this.#ws.readyState !== WebSocket.OPEN)
      return false;
    try {
      this.#ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }
  async#connect() {
    if (this.#closed)
      return;
    if (this.#certPin !== undefined) {
      try {
        await verifyRelayTlsPin(this.#relayUrl, this.#certPin, this.#connectTimeoutMs);
      } catch {
        this.#scheduleReconnect();
        return;
      }
    }
    if (this.#closed)
      return;
    let ws;
    try {
      const wsUrl = relayWsUrl(this.#dialUrl);
      if (this.#invoker) {
        const token = await this.#invoker.token();
        if (this.#closed)
          return;
        if (!token || /\s/.test(token))
          throw new Error("invalid_invoker_token");
        ws = new WebSocket(wsUrl, {
          headers: { "X-Serverless-Authorization": "Bearer " + token }
        });
      } else
        ws = this.#trustedLeafPem ? new WebSocket(wsUrl, { tls: { rejectUnauthorized: true, ca: this.#trustedLeafPem } }) : this.#certPin !== undefined ? new WebSocket(wsUrl, { tls: { rejectUnauthorized: false } }) : new WebSocket(wsUrl);
    } catch {
      this.#scheduleReconnect();
      return;
    }
    this.#ws = ws;
    ws.addEventListener("message", (event) => {
      const raw = typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8");
      this.#onMessage(ws, raw);
    });
    ws.addEventListener("close", () => {
      if (this.#ws !== ws)
        return;
      this.#ws = null;
      this.#registered = false;
      if (this.#heartbeatTimer !== null) {
        clearInterval(this.#heartbeatTimer);
        this.#heartbeatTimer = null;
      }
      this.#failAllStreams(new Error("p2p_relay_disconnected"));
      this.#scheduleReconnect();
    });
    ws.addEventListener("error", () => {});
  }
  #scheduleReconnect() {
    if (this.#closed || this.#reconnectTimer !== null)
      return;
    const delay = BACKOFF_MS[Math.min(this.#attempt, BACKOFF_MS.length - 1)];
    this.#attempt += 1;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      this.#connect();
    }, delay);
    this.#reconnectTimer.unref?.();
  }
  #failAllStreams(error) {
    for (const stream of this.#outbound.values())
      this.#failOutbound(stream, error);
    this.#outbound.clear();
    for (const stream of this.#inbound.values()) {
      stream.closed = true;
      stream.abort.abort();
    }
    this.#inbound.clear();
  }
  #failOutbound(stream, error) {
    if (stream.closed)
      return;
    stream.closed = true;
    if (stream.timer !== null) {
      clearTimeout(stream.timer);
      stream.timer = null;
    }
    this.#outbound.delete(stream.streamId);
    if (!stream.accepted) {
      stream.onError(error);
    } else if (stream.onResHead !== null) {
      stream.onResHead = null;
      stream.onError(error);
    } else if (stream.bodyController !== null) {
      try {
        stream.bodyController.error(error);
      } catch {}
      stream.bodyController = null;
    }
  }
  #directory = new Map;
  async friend(action, code, connectMs) {
    await this.waitConnected(connectMs);
    const id = newStreamId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#directory.delete(id);
        reject(new Error("directory_timeout"));
      }, 5000);
      const finish = (msg) => {
        clearTimeout(timer);
        this.#directory.delete(id);
        if (msg.error)
          reject(new Error("directory_unavailable"));
        else
          resolve(msg);
      };
      this.#directory.set(id, finish);
      if (!this.#send({ type: "friend", action, code, id }))
        finish({ error: true });
    });
  }
  #onMessage(ws, raw) {
    if (this.#ws !== ws)
      return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isRecord(msg) || typeof msg.type !== "string")
      return;
    if (msg.type === "hello" && typeof msg.challenge === "string") {
      const at = this.#now();
      this.#send({
        type: "register",
        engineId: this.#identity.id,
        publicKey: this.#identity.publicKey,
        at,
        signature: signRelayRegister(this.#identity, msg.challenge, at)
      });
      return;
    }
    if (msg.type === "registered") {
      this.#registered = true;
      this.#attempt = 0;
      for (const waiter of this.#waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
      if (this.#heartbeatTimer !== null)
        clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = setInterval(() => {
        this.#send({ type: "ping" });
      }, this.#heartbeatMs);
      this.#heartbeatTimer.unref?.();
      return;
    }
    if (msg.type === "friend" && typeof msg.id === "string")
      return this.#directory.get(msg.id)?.(msg);
    if (msg.type === "pong")
      return;
    if (msg.type === "error") {
      const streamId = typeof msg.streamId === "string" ? msg.streamId : null;
      const code = typeof msg.code === "string" ? msg.code : "relay_error";
      const message = typeof msg.message === "string" ? msg.message : code;
      if (streamId !== null) {
        const out = this.#outbound.get(streamId);
        if (out !== undefined)
          this.#failOutbound(out, new Error(`${code}: ${message}`));
      }
      return;
    }
    if (msg.type === "open") {
      this.#handleInboundOpen(msg);
      return;
    }
    if (msg.type === "accept") {
      this.#handleOutboundAccept(msg);
      return;
    }
    if (msg.type === "data") {
      this.#handleData(msg);
      return;
    }
    if (msg.type === "close") {
      this.#handleClose(msg);
      return;
    }
  }
  #handleInboundOpen(msg) {
    const from = msg.from;
    const streamId = msg.streamId;
    const fromPublicKey = msg.fromPublicKey;
    const ephPub = msg.ephPub;
    const at = msg.at;
    const signature = msg.signature;
    if (!isEngineId(from) || typeof streamId !== "string" || !P2P_STREAM_ID_PATTERN.test(streamId) || !isPublicKey(fromPublicKey) || !isX25519PublicKey(ephPub) || typeof at !== "number" || typeof signature !== "string")
      return;
    if (Math.abs(this.#now() - at) > P2P_AUTH_WINDOW_MS) {
      this.#send({ type: "close", to: from, streamId, reason: "clock_skew" });
      return;
    }
    if (!verifyTunnelOpen(fromPublicKey, { streamId, fromEngineId: from, toEngineId: this.#identity.id, ephPub, at }, signature)) {
      this.#send({ type: "close", to: from, streamId, reason: "signature_refused" });
      return;
    }
    if (this.#inbound.has(streamId) || this.#inbound.size >= 256) {
      this.#send({ type: "close", to: from, streamId, reason: "busy" });
      return;
    }
    const eph = generateEphemeralX25519();
    let keys;
    try {
      keys = deriveTunnelKeys(eph.privateKey, ephPub, { streamId, initiatorEngineId: from, responderEngineId: this.#identity.id });
    } catch {
      this.#send({ type: "close", to: from, streamId, reason: "key_exchange_failed" });
      return;
    }
    this.#inbound.set(streamId, {
      streamId,
      peerEngineId: from,
      peerPublicKey: fromPublicKey,
      keys,
      recvSeq: 0,
      sendSeq: 0,
      head: null,
      bodyChunks: [],
      bodyBytes: 0,
      abort: new AbortController,
      dispatched: false,
      closed: false
    });
    this.#send({
      type: "accept",
      to: from,
      streamId,
      ephPub: eph.publicKey,
      signature: signTunnelAccept(this.#identity, { streamId, fromEngineId: from, fromEphPub: ephPub, toEphPub: eph.publicKey })
    });
  }
  #handleInboundData(stream, seq, kind, box) {
    if (stream.closed || seq !== stream.recvSeq) {
      this.#closeInbound(stream, "sequence_error");
      return;
    }
    stream.recvSeq += 1;
    let plain;
    try {
      plain = decryptTunnelFrame(stream.keys.i2r, 0, seq, stream.streamId, kind, box);
    } catch {
      this.#closeInbound(stream, "decrypt_failed");
      return;
    }
    if (kind === TUNNEL_FRAME.reqHead) {
      if (stream.head !== null) {
        this.#closeInbound(stream, "duplicate_head");
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(plain.toString("utf8"));
      } catch {
        this.#closeInbound(stream, "invalid_head");
        return;
      }
      if (!isRecord(parsed) || typeof parsed.method !== "string" || typeof parsed.path !== "string" || !parsed.path.startsWith("/")) {
        this.#closeInbound(stream, "invalid_head");
        return;
      }
      const headers = {};
      if (isRecord(parsed.headers)) {
        for (const [k, v] of Object.entries(parsed.headers))
          if (typeof v === "string")
            headers[k] = v;
      }
      stream.head = { method: parsed.method.toUpperCase(), path: parsed.path, headers };
      return;
    }
    if (kind === TUNNEL_FRAME.reqBody) {
      if (stream.head === null || stream.dispatched) {
        this.#closeInbound(stream, "unexpected_body");
        return;
      }
      stream.bodyBytes += plain.byteLength;
      if (stream.bodyBytes > this.#maxRequestBytes) {
        this.#closeInbound(stream, "body_too_large");
        return;
      }
      stream.bodyChunks.push(plain);
      return;
    }
    if (kind === TUNNEL_FRAME.reqEnd) {
      if (stream.head === null || stream.dispatched) {
        this.#closeInbound(stream, "unexpected_end");
        return;
      }
      stream.dispatched = true;
      this.#dispatchInbound(stream);
    }
  }
  async#dispatchInbound(stream) {
    const head = stream.head;
    const body = stream.bodyChunks.length === 0 ? undefined : Buffer.concat(stream.bodyChunks);
    stream.bodyChunks = [];
    const url = `https://p2p.local${head.path}`;
    const hasBody = body !== undefined && head.method !== "GET" && head.method !== "HEAD";
    const request = new Request(url, {
      method: head.method,
      headers: head.headers,
      ...hasBody ? { body } : {},
      signal: stream.abort.signal
    });
    let response;
    try {
      const handled = this.#handler === null ? null : await this.#handler(request, {
        engineId: stream.peerEngineId,
        publicKey: stream.peerPublicKey
      });
      response = handled ?? Response.json({ code: "not_found", message: "Not found." }, { status: 404 });
    } catch {
      response = Response.json({ code: "internal_error", message: "Tunnel handler failed." }, { status: 500 });
    }
    if (stream.closed) {
      await response.body?.cancel().catch(() => {
        return;
      });
      return;
    }
    const outHeaders = {};
    response.headers.forEach((value, key) => {
      outHeaders[key] = value;
    });
    this.#sendEncryptedResponse(stream, TUNNEL_FRAME.resHead, Buffer.from(JSON.stringify({ status: response.status, headers: outHeaders }), "utf8"));
    if (response.body !== null) {
      const reader = response.body.getReader();
      try {
        for (;; ) {
          if (stream.closed) {
            await reader.cancel().catch(() => {
              return;
            });
            return;
          }
          const next = await reader.read();
          if (next.done)
            break;
          for (const chunk of sliceChunks(Buffer.from(next.value))) {
            if (stream.closed) {
              await reader.cancel().catch(() => {
                return;
              });
              return;
            }
            if (!this.#sendEncryptedResponse(stream, TUNNEL_FRAME.resBody, chunk)) {
              await reader.cancel().catch(() => {
                return;
              });
              this.#closeInbound(stream, "send_failed");
              return;
            }
          }
        }
      } catch {
        if (!stream.closed)
          this.#closeInbound(stream, "body_read_failed");
        return;
      }
    }
    if (!stream.closed) {
      this.#sendEncryptedResponse(stream, TUNNEL_FRAME.resEnd, Buffer.alloc(0));
      stream.closed = true;
      this.#inbound.delete(stream.streamId);
    }
  }
  #sendEncryptedResponse(stream, kind, plaintext) {
    const seq = stream.sendSeq++;
    const box = encryptTunnelFrame(stream.keys.r2i, 1, seq, stream.streamId, kind, plaintext);
    return this.#send({ type: "data", to: stream.peerEngineId, streamId: stream.streamId, seq, kind, box });
  }
  #closeInbound(stream, reason) {
    if (stream.closed)
      return;
    stream.closed = true;
    stream.abort.abort();
    this.#inbound.delete(stream.streamId);
    this.#send({ type: "close", to: stream.peerEngineId, streamId: stream.streamId, reason });
  }
  #handleOutboundAccept(msg) {
    const from = msg.from;
    const streamId = msg.streamId;
    const toPublicKey = msg.toPublicKey;
    const ephPub = msg.ephPub;
    const signature = msg.signature;
    if (typeof streamId !== "string")
      return;
    const stream = this.#outbound.get(streamId);
    if (stream === undefined || stream.accepted)
      return;
    if (from !== stream.peerEngineId || toPublicKey !== stream.peerPublicKey || !isX25519PublicKey(ephPub) || typeof signature !== "string") {
      this.#failOutbound(stream, new Error("p2p_peer_key_mismatch"));
      return;
    }
    if (!verifyTunnelAccept(stream.peerPublicKey, {
      streamId,
      fromEngineId: this.#identity.id,
      toEngineId: stream.peerEngineId,
      fromEphPub: stream.eph.publicKey,
      toEphPub: ephPub
    }, signature)) {
      this.#failOutbound(stream, new Error("p2p_peer_signature_refused"));
      return;
    }
    let keys;
    try {
      keys = deriveTunnelKeys(stream.eph.privateKey, ephPub, { streamId, initiatorEngineId: this.#identity.id, responderEngineId: stream.peerEngineId });
    } catch (error) {
      this.#failOutbound(stream, error instanceof Error ? error : new Error("p2p_key_exchange_failed"));
      return;
    }
    stream.keys = keys;
    stream.accepted = true;
    if (stream.timer !== null) {
      clearTimeout(stream.timer);
      stream.timer = null;
    }
    stream.onAccept(keys);
  }
  #handleOutboundData(stream, seq, kind, box) {
    if (stream.closed || stream.keys === null || seq !== stream.recvSeq) {
      this.#failOutbound(stream, new Error("p2p_sequence_error"));
      return;
    }
    stream.recvSeq += 1;
    let plain;
    try {
      plain = decryptTunnelFrame(stream.keys.r2i, 1, seq, stream.streamId, kind, box);
    } catch {
      this.#failOutbound(stream, new Error("p2p_decrypt_failed"));
      return;
    }
    if (kind === TUNNEL_FRAME.resHead) {
      const cb = stream.onResHead;
      if (cb === null) {
        this.#failOutbound(stream, new Error("p2p_duplicate_head"));
        return;
      }
      stream.onResHead = null;
      let parsed;
      try {
        parsed = JSON.parse(plain.toString("utf8"));
      } catch {
        this.#failOutbound(stream, new Error("p2p_invalid_head"));
        return;
      }
      if (!isRecord(parsed) || typeof parsed.status !== "number") {
        this.#failOutbound(stream, new Error("p2p_invalid_head"));
        return;
      }
      const headers = {};
      if (isRecord(parsed.headers)) {
        for (const [k, v] of Object.entries(parsed.headers))
          if (typeof v === "string")
            headers[k] = v;
      }
      cb(parsed.status, headers);
      return;
    }
    if (kind === TUNNEL_FRAME.resBody) {
      if (stream.bodyController !== null) {
        try {
          stream.bodyController.enqueue(new Uint8Array(plain));
        } catch {}
      }
      return;
    }
    if (kind === TUNNEL_FRAME.resEnd) {
      stream.closed = true;
      this.#outbound.delete(stream.streamId);
      if (stream.bodyController !== null) {
        try {
          stream.bodyController.close();
        } catch {}
        stream.bodyController = null;
      }
    }
  }
  #handleData(msg) {
    const streamId = msg.streamId;
    const seq = msg.seq;
    const kind = msg.kind;
    const box = msg.box;
    if (typeof streamId !== "string" || typeof seq !== "number" || typeof kind !== "number" || typeof box !== "string")
      return;
    const inbound = this.#inbound.get(streamId);
    if (inbound !== undefined && msg.from === inbound.peerEngineId) {
      this.#handleInboundData(inbound, seq, kind, box);
      return;
    }
    const outbound = this.#outbound.get(streamId);
    if (outbound !== undefined && msg.from === outbound.peerEngineId) {
      this.#handleOutboundData(outbound, seq, kind, box);
    }
  }
  #handleClose(msg) {
    const streamId = msg.streamId;
    if (typeof streamId !== "string")
      return;
    const inbound = this.#inbound.get(streamId);
    if (inbound !== undefined && msg.from === inbound.peerEngineId) {
      inbound.closed = true;
      inbound.abort.abort();
      this.#inbound.delete(streamId);
    }
    const outbound = this.#outbound.get(streamId);
    if (outbound !== undefined && msg.from === outbound.peerEngineId) {
      const reason = typeof msg.reason === "string" ? msg.reason : "peer_closed";
      this.#failOutbound(outbound, new Error(`p2p_closed:${reason}`));
    }
  }
  dialFetch(peerEngineId, peerPublicKey) {
    if (!isEngineId(peerEngineId) || !isPublicKey(peerPublicKey))
      throw new Error("Invalid peer engine identity.");
    return Object.assign(async (input, init) => {
      if (init?.signal?.aborted)
        throw new DOMException("The operation was aborted.", "AbortError");
      await this.waitConnected();
      const rawUrl = typeof input === "string" || input instanceof URL ? String(input) : input.url;
      let path;
      try {
        const parsed = new URL(rawUrl);
        path = parsed.pathname + parsed.search;
      } catch {
        const slash = rawUrl.indexOf("/", rawUrl.indexOf("://") + 3);
        path = slash === -1 ? "/" : rawUrl.slice(slash);
      }
      if (!path.startsWith("/"))
        path = `/${path}`;
      const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : undefined) ?? "GET").toUpperCase();
      const headers = {};
      new Headers(init?.headers ?? (typeof input === "object" && "headers" in input ? input.headers : undefined)).forEach((value, key) => {
        headers[key] = value;
      });
      const bodyChunks = await readBodyChunks(init?.body ?? (typeof input === "object" && "body" in input ? input.body : undefined));
      const streamId = newStreamId();
      const eph = generateEphemeralX25519();
      let sendSeq = 0;
      const closeRemote = (reason) => {
        const current = this.#outbound.get(streamId);
        if (current !== undefined) {
          current.closed = true;
          if (current.timer !== null) {
            clearTimeout(current.timer);
            current.timer = null;
          }
          this.#outbound.delete(streamId);
          this.#send({ type: "close", to: peerEngineId, streamId, reason });
        }
      };
      const onAbort = () => {
        const current = this.#outbound.get(streamId);
        if (current !== undefined) {
          this.#send({ type: "close", to: peerEngineId, streamId, reason: "aborted" });
          this.#failOutbound(current, new DOMException("The operation was aborted.", "AbortError"));
        }
      };
      init?.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const response = await new Promise((resolve, reject) => {
          const stream = {
            streamId,
            peerEngineId,
            peerPublicKey,
            eph,
            keys: null,
            recvSeq: 0,
            accepted: false,
            onAccept: (keys) => {
              const headBuf = Buffer.from(JSON.stringify({ method, path, headers }), "utf8");
              const sendChunk = (kind, data) => {
                const seq = sendSeq++;
                const box = encryptTunnelFrame(keys.i2r, 0, seq, streamId, kind, data);
                return this.#send({ type: "data", to: peerEngineId, streamId, seq, kind, box });
              };
              if (!sendChunk(TUNNEL_FRAME.reqHead, headBuf)) {
                this.#failOutbound(stream, new Error("p2p_send_failed"));
                return;
              }
              for (const chunk of bodyChunks) {
                if (!sendChunk(TUNNEL_FRAME.reqBody, chunk)) {
                  this.#failOutbound(stream, new Error("p2p_send_failed"));
                  return;
                }
              }
              if (!sendChunk(TUNNEL_FRAME.reqEnd, Buffer.alloc(0))) {
                this.#failOutbound(stream, new Error("p2p_send_failed"));
                return;
              }
            },
            onError: (err) => reject(err),
            onResHead: (status, resHeaders) => {
              const bodyStream = new ReadableStream({
                start: (controller) => {
                  stream.bodyController = controller;
                },
                cancel: () => {
                  closeRemote("cancelled");
                }
              });
              if (status === 204 || status === 304) {
                stream.bodyController = null;
                resolve(new Response(null, { status, headers: resHeaders }));
              } else {
                resolve(new Response(bodyStream, { status, headers: resHeaders }));
              }
            },
            bodyController: null,
            closed: false,
            timer: null
          };
          stream.timer = setTimeout(() => {
            this.#send({ type: "close", to: peerEngineId, streamId, reason: "handshake_timeout" });
            this.#failOutbound(stream, new Error("p2p_handshake_timeout"));
          }, this.#handshakeTimeoutMs);
          stream.timer.unref?.();
          this.#outbound.set(streamId, stream);
          const at = this.#now();
          if (!this.#send({
            type: "open",
            to: peerEngineId,
            streamId,
            ephPub: eph.publicKey,
            at,
            signature: signTunnelOpen(this.#identity, { streamId, toEngineId: peerEngineId, ephPub: eph.publicKey, at })
          })) {
            this.#failOutbound(stream, new Error("p2p_relay_not_connected"));
          }
        });
        return response;
      } finally {
        if (this.#outbound.get(streamId)?.closed !== false) {
          init?.signal?.removeEventListener("abort", onAbort);
        }
      }
    }, { preconnect: () => {} });
  }
}

// ../voxloom/sdk/pm-link/protocol.ts
import { randomUUID as randomUUID3 } from "crypto";
var tag = "fly.pm.v1";
var base = "/api/pm-link/v1/";
function invitation(db, name) {
  const { id: engineId, publicKey } = db.identity;
  const card = { tag, engineId, publicKey, agentId: db.agentId, id: randomUUID3(), expires: Date.now() + 600000, name: stringValue(name, 80) };
  const proof = db.identity.sign(canonicalJson(card));
  db.put("invitation", { id: card.id, expires: card.expires, proofHash: sha256Hex(proof) });
  return tag + "." + Buffer.from(JSON.stringify({ ...card, proof })).toString("base64url");
}
function importInvite(db, invite) {
  check(stringValue(invite, 2048).startsWith(tag + "."), "invalid_invite");
  const { proof, ...card } = JSON.parse(Buffer.from(invite.slice(tag.length + 1), "base64url").toString());
  check(card.tag === tag && isEngineId(card.engineId) && card.engineId !== db.identity.id && isPublicKey(card.publicKey) && verifySignature(card.publicKey, canonicalJson(card), proof), "invalid_invite");
  check(Number.isSafeInteger(card.expires) && card.expires > Date.now(), "invite_expired");
  const link = {
    id: id(card.id),
    engineId: card.engineId,
    publicKey: card.publicKey,
    agentId: id(card.agentId),
    expires: card.expires,
    proof,
    name: stringValue(card.name, 80),
    fingerprint: fingerprintOf(card.publicKey),
    direction: "out",
    state: "pending"
  };
  const previous = db.get("links", link.id);
  if (previous) {
    check(previous.direction === "out" && previous.engineId === link.engineId && previous.publicKey === link.publicKey && previous.agentId === link.agentId && previous.state !== "revoked", "invalid_invite");
    return;
  }
  db.put("links", link, link.id);
  db.log("import", link.id);
}
var states = {
  submitted: "TASK_STATE_SUBMITTED",
  working: "TASK_STATE_WORKING",
  input: "TASK_STATE_INPUT_REQUIRED",
  completed: "TASK_STATE_COMPLETED",
  failed: "TASK_STATE_FAILED",
  rejected: "TASK_STATE_REJECTED",
  cancelled: "TASK_STATE_CANCELED"
};
var message = (m, t) => ({
  messageId: m.messageId,
  taskId: t.id,
  contextId: t.contextId,
  role: m.author === "owner" ? "ROLE_AGENT" : "ROLE_USER",
  parts: [{ text: m.text }]
});
function project(t) {
  check(t.state !== "queued");
  const history = t.messages.map((m) => message(m, t));
  const last = history.at(-1);
  return {
    id: t.id,
    contextId: t.contextId,
    history,
    status: { state: states[t.state], ...last?.role === "ROLE_AGENT" ? { message: last } : {} },
    metadata: { "fly.pm.revision": t.revision, "fly.pm.ownerApproval": t.state === "submitted" || t.execution?.state === "approval" && t.state === "working" ? "pending" : t.state === "rejected" ? "denied" : "resolved" }
  };
}
function obj(value) {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value;
}
function body(parts) {
  check(Array.isArray(parts) && parts.length === 1 && Object.keys(obj(parts[0])).join() === "text");
  return stringValue(parts[0].text);
}
function readTask(input, work) {
  const task = obj(input);
  const state = Object.keys(states).find((k) => states[k] === obj(task.status).state);
  const revision = obj(task.metadata)["fly.pm.revision"];
  check(state && typeof revision === "number" && Number.isSafeInteger(revision) && revision >= Math.max(1, work.revision) && task.contextId === work.contextId && Array.isArray(task.history) && task.history.length > 0 && task.history.length <= 128);
  const taskId = id(task.id);
  check(work.state === "queued" || taskId === work.id, "task_mismatch");
  const messages = task.history.map((raw) => {
    const m = obj(raw);
    check(m.taskId === taskId && m.contextId === task.contextId && (m.role === "ROLE_AGENT" || m.role === "ROLE_USER"));
    return { messageId: id(m.messageId), author: m.role === "ROLE_AGENT" ? "owner" : "requester", text: body(m.parts) };
  });
  check(new Set(messages.map((m) => m.messageId)).size === messages.length);
  const expected = work.cancel && work.pending?.taskId && !messages.some((m) => m.messageId === work.pending.messageId) ? work.messages.slice(0, -1) : work.messages;
  check(canonicalJson(messages.slice(0, expected.length)) === canonicalJson(expected), "history_mismatch");
  check(messages.slice(expected.length).every((m) => m.author === "owner"), "unexpected_sender");
  const result = { id: taskId, direction: "out", contactId: work.contactId, contextId: work.contextId, state, revision, messages };
  if (work.cancel && !terminal(state))
    result.cancel = true;
  return result;
}
function receive(db, link, raw, route) {
  const m = obj(raw);
  check(m.role === "ROLE_USER" && Object.keys(m).every((k) => ["role", "parts", "messageId", "contextId", "taskId"].includes(k)));
  const msg = {
    messageId: id(m.messageId),
    contextId: id(m.contextId),
    text: body(m.parts),
    ...m.taskId !== undefined ? { taskId: id(m.taskId) } : {}
  };
  const prior = db.receipt(link, msg);
  if (prior)
    return prior;
  check(!db.get("cancelled", link.id + "/" + msg.messageId), "message_conflict");
  let work;
  if (msg.taskId) {
    const t = db.get("tasks", msg.taskId);
    check(t && t.direction === "in" && t.contactId === link.id && t.route === route && t.contextId === msg.contextId && t.state === "input", "invalid_reply");
    work = t;
    work.state = "working";
    work.revision++;
  } else {
    check(db.all("tasks").filter((t) => t.contactId === link.id && !terminal(t.state)).length < 16, "capacity");
    work = {
      id: randomUUID3(),
      contactId: link.id,
      direction: "in",
      contextId: msg.contextId,
      state: "submitted",
      revision: 1,
      route,
      messages: []
    };
  }
  check(work.messages.length < 127 && !work.messages.some((m) => m.messageId === msg.messageId));
  work.messages.push({ messageId: msg.messageId, text: msg.text, author: "requester" });
  if (!msg.taskId && db.role === "aerie" && link.ceiling) {
    work.execution = { state: "queued" };
    work.state = "working";
    db.put("executions", { taskId: work.id, ceiling: link.ceiling }, work.id);
  }
  db.record(link, msg, work);
  db.save(work, msg.taskId ? "reply" : "received");
  return work;
}
function dispatch(db, peer, path, request) {
  const binding = db.get("binding");
  check(binding && path === base + binding.agentId, "denied");
  const contactId = id(request.contactId);
  let link = db.get("links", contactId);
  if (!link && request.op === "pair") {
    const invitation = db.get("invitation");
    check(invitation && invitation.id === contactId && invitation.expires > Date.now() && invitation.proofHash === sha256Hex(stringValue(request.proof, 128)), "denied");
    const fingerprint = fingerprintOf(peer.publicKey);
    link = {
      ...peer,
      id: contactId,
      direction: "in",
      name: "Device " + fingerprint,
      fingerprint,
      state: "pending",
      agentId: binding.agentId,
      expires: invitation.expires
    };
    db.drop("invitation");
    db.put("links", link, link.id);
    db.log("pair_requested", link.id, 0, binding.route);
  }
  check(link && link.direction === "in" && link.engineId === peer.engineId && link.publicKey === peer.publicKey && binding.agentId === link.agentId && link.state !== "revoked", "denied");
  check(link.state !== "pending" || link.expires > Date.now(), "denied");
  if (request.op === "pair")
    return {
      state: link.state,
      agentId: link.agentId,
      ...link.state === "active" ? { agent: {
        name: binding.name,
        version: "1",
        protocolVersion: "1.0",
        supportedMethods: ["SendMessage", "GetTask", "CancelTask"],
        approvalMode: link.ceiling ? "delegated-pm" : "local-owner"
      } } : {}
    };
  check(link.state === "active" && request.op === "rpc", "denied");
  const rpc = obj(request.rpc);
  check(rpc.jsonrpc === "2.0" && typeof rpc.id === "string");
  const params = obj(rpc.params);
  let work;
  if (rpc.method === "SendMessage")
    work = receive(db, link, params.message, binding.route);
  else {
    check(rpc.method === "GetTask" || rpc.method === "CancelTask" || rpc.method === "CancelSubmission");
    let taskId;
    if (rpc.method === "CancelSubmission") {
      const key = link.id + "/" + id(params.messageId);
      const receipt = db.get("receipts", key);
      if (!receipt) {
        db.put("cancelled", { at: Date.now() }, key);
        return { jsonrpc: "2.0", id: rpc.id, result: null };
      }
      taskId = receipt.taskId;
    } else
      taskId = id(params.id);
    const t = db.get("tasks", taskId);
    check(t && t.direction === "in" && t.route === binding.route && t.contactId === link.id, "denied");
    work = t;
    if (rpc.method !== "GetTask" && !terminal(t.state)) {
      t.state = "cancelled";
      t.revision++;
      db.save(t, "cancel");
    }
  }
  const task = project(work);
  return { jsonrpc: "2.0", id: rpc.id, result: rpc.method === "SendMessage" ? { task } : task };
}
async function inbound(db, req, peer) {
  try {
    const url = new URL(req.url);
    check(req.method === "POST" && !url.search && req.headers.get("a2a-version") === "1.0" && req.headers.get("content-type") === "application/json" && peer.engineId !== db.identity.id);
    const data = obj(await req.json());
    return Response.json(db.atomic(() => dispatch(db, peer, url.pathname, data)));
  } catch (e) {
    const code = e instanceof Error ? e.message : "";
    return Response.json({ error: "unavailable" }, { status: code === "denied" ? 403 : code === "capacity" ? 429 : code === "message_conflict" || code === "invalid_reply" ? 409 : 400 });
  }
}

// ../voxloom/sdk/pm-link/engine.ts
function decide(db, cmd) {
  db.bound(cmd.route);
  const task = db.get("tasks", id(cmd.taskId));
  check(task && task.route === cmd.route && task.direction === "in" && db.get("links", task.contactId)?.state === "active", "route_mismatch");
  check(task.revision === cmd.revision, "stale_decision");
  check(!task.execution, "pm_managed");
  const action = cmd.action;
  if (action === "accept" || action === "decline") {
    check(task.state === "submitted", "not_pending");
    task.state = action === "accept" ? "working" : "rejected";
  } else {
    check(task.state === "working" && ["question", "progress", "complete", "fail"].includes(action), "not_working");
    if (action === "question" || action === "progress")
      check(task.messages.length < 125, "history_limit");
    task.state = action === "question" ? "input" : action === "complete" ? "completed" : action === "fail" ? "failed" : "working";
    task.messages.push({ messageId: randomUUID4(), author: "owner", text: stringValue(cmd.text) });
  }
  task.revision++;
  db.save(task, action);
}
function queue(db, cmd) {
  const link = db.get("links", id(cmd.contactId));
  check(link && link.direction === "out" && link.state === "active", "not_authorized");
  const messageId = id(cmd.messageId);
  const text = stringValue(cmd.text);
  const receipt = db.get("receipts", link.id + "/" + messageId);
  const known = receipt ? db.get("tasks", receipt.taskId) : null;
  const taskId = cmd.taskId === undefined ? undefined : id(cmd.taskId);
  const work = taskId ? db.get("tasks", taskId) : null;
  const contextId = known?.contextId ?? work?.contextId ?? randomUUID4();
  const message = { messageId, text, contextId, ...taskId ? { taskId } : {} };
  if (db.receipt(link, message))
    return;
  if (taskId) {
    check(work && work.contactId === link.id && work.direction === "out" && work.state === "input" && !work.pending && !work.cancel && work.messages.length < 127, "invalid_reply");
  } else {
    check(db.all("tasks").filter((t) => t.contactId === link.id && !terminal(t.state)).length < 16, "capacity");
  }
  const task = work ?? { id: randomUUID4(), direction: "out", contactId: link.id, state: "queued", messages: [], revision: 0, contextId };
  task.messages.push({ messageId, text, author: "requester" });
  task.pending = message;
  db.record(link, message, task);
  db.save(task, "enqueued");
}

class PmEngine {
  options;
  ledger;
  #client;
  #warning = "";
  #closed = false;
  #refreshing;
  #probe;
  #probeAbort;
  #nextProbe = 0;
  #nextOfficialProbe = 0;
  #generation = 0;
  constructor(options) {
    this.options = options;
    this.ledger = new Ledger(options.home, options.role, options.legacy);
    this.#connect();
  }
  #connect() {
    this.#generation++;
    this.#probeAbort?.abort();
    this.#probeAbort = undefined;
    this.#client?.close();
    this.#client = undefined;
    this.#warning = "";
    const db = this.ledger;
    const network = validateNetwork(db.get("network"));
    if (network.mode !== "custom")
      return;
    this.#startClient(network);
  }
  #startClient(network) {
    const db = this.ledger;
    const options = {
      identity: db.identity,
      maxRequestBytes: 65536,
      relayUrl: network.mode === "custom" ? network.url : OFFICIAL,
      ...network.mode === "custom" && network.certPin ? { certPin: network.certPin } : {},
      ...network.mode === "custom" && network.url === WORK_NETWORK.url && network.certPin === WORK_NETWORK.certPin ? { trustedLeafPem: WORK_CERTIFICATE } : {},
      ...this.options.privateInvoker ? { privateInvoker: this.options.privateInvoker } : {},
      handler: (request, peer) => inbound(db, request, peer)
    };
    const client = this.options.clientFactory?.(options) ?? new P2pRelayClient(options);
    this.#client = client;
    client.start();
  }
  #hasIntent() {
    const now = (this.options.now ?? Date.now)();
    return !!this.ledger.get("officialEnabled") || (this.ledger.get("invitation")?.expires ?? 0) > now || this.ledger.all("links").some((link) => link.state === "active" || link.state === "pending" && link.expires > now);
  }
  async#ensureNetwork() {
    const mode = this.ledger.get("network")?.mode;
    if (this.#closed || mode !== "official" && mode !== "auto" || !this.#hasIntent() || this.#client)
      return;
    if (this.#probe)
      return this.#probe;
    const now = (this.options.now ?? Date.now)();
    if (now < this.#nextProbe)
      return;
    this.#nextProbe = now + (mode === "auto" ? 15000 : OFFICIAL_PROBE_INTERVAL_MS);
    const generation = this.#generation, controller = new AbortController;
    this.#probeAbort = controller;
    const timeout = setTimeout(() => controller.abort(), mode === "auto" ? 7000 : 5000);
    const probe = (async () => {
      const choice = mode === "auto" ? this.ledger.get("autoChoice")?.choice : "official";
      let selected;
      let work = false;
      if (choice !== "official")
        try {
          work = await (this.options.workProbe ?? workReady)(controller.signal);
        } catch {}
      if (work)
        selected = "work104";
      else if (choice !== "work104" && !controller.signal.aborted && (mode === "official" || now >= this.#nextOfficialProbe)) {
        this.#nextOfficialProbe = now + OFFICIAL_PROBE_INTERVAL_MS;
        if (await officialReady(this.options.readinessFetch, controller.signal))
          selected = "official";
      }
      if (selected && !controller.signal.aborted && !this.#closed && generation === this.#generation && this.ledger.get("network")?.mode === mode && this.#hasIntent()) {
        if (mode === "auto" && !choice)
          this.ledger.put("autoChoice", { choice: selected });
        this.#startClient(selected === "work104" ? WORK_NETWORK : { mode: "official" });
      }
    })().finally(() => {
      clearTimeout(timeout);
      if (this.#probe === probe)
        this.#probe = undefined;
      if (this.#probeAbort === controller)
        this.#probeAbort = undefined;
    });
    this.#probe = probe;
    return probe;
  }
  async ready(ms = 3000) {
    check(this.#client, "network_unavailable");
    await this.#client.waitConnected(ms);
  }
  close() {
    if (this.#closed)
      return;
    this.#closed = true;
    this.#generation++;
    this.#probeAbort?.abort();
    this.#client?.close();
    this.#client = undefined;
    this.ledger.db.close();
  }
  snapshot() {
    const db = this.ledger;
    const { id: engineId, publicKey, fingerprint } = db.identity;
    const network = db.get("network");
    const binding = db.get("binding");
    const route = binding?.route ?? db.get("lastRoute")?.route;
    const inv = db.get("invitation");
    const now = (this.options.now ?? Date.now)();
    return {
      role: this.options.role,
      engineId,
      publicKey,
      fingerprint,
      network,
      binding,
      ...inv && inv.expires > now ? { invitationExpiresAt: inv.expires } : {},
      ...network.mode === "auto" && db.get("autoChoice") ? { selectedNetwork: db.get("autoChoice").choice } : {},
      connection: network.mode === "off" ? "off" : !this.#client ? "unreleased" : this.#client.connected ? "online" : "connecting",
      contacts: db.all("links").map(({ id, name, fingerprint, direction, state, ceiling }) => ({
        id,
        name,
        fingerprint,
        direction,
        state,
        ...ceiling && state === "active" ? { delegated: true, ...direction === "in" ? { ceiling } : {} } : {}
      })),
      tasks: db.all("tasks").filter((t) => t.direction === "out" || t.route === route).map(({ id, contextId, contactId, direction, state, revision, messages, pending, cancel, execution }) => ({
        id,
        contextId,
        contactId,
        direction,
        state,
        revision,
        messages,
        ...execution ? { execution } : {},
        ...cancel ? { delivery: "cancelling" } : pending ? { delivery: "pending" } : {}
      })),
      ...this.#warning ? { warning: this.#warning } : {}
    };
  }
  async call(cmd) {
    check(!this.#closed && cmd && typeof cmd === "object");
    const db = this.ledger;
    let invite;
    db.atomic(() => {
      switch (cmd.op) {
        case "status":
        case "sync":
          break;
        case "configure":
          check(!this.options.privateInvoker, "fixed_staging_network");
          if (cmd.network.mode !== "auto" || db.get("network")?.mode !== "auto")
            db.drop("autoChoice");
          db.put("network", validateNetwork(cmd.network));
          if (cmd.network.mode === "official")
            db.put("officialEnabled", { enabled: true });
          else
            db.drop("officialEnabled");
          db.log("network", cmd.network.mode);
          break;
        case "export": {
          const route = validateRoute(db.role, cmd.route);
          if (db.get("binding"))
            db.bound(route);
          db.put("binding", { route, name: stringValue(cmd.name, 80), agentId: db.agentId });
          db.put("lastRoute", { route });
          invite = invitation(db, cmd.name);
          db.log("export", db.agentId, 0, route);
          break;
        }
        case "disable":
          db.drop("binding");
          db.drop("invitation");
          for (const link of db.all("links"))
            if (link.direction === "in" && link.state !== "revoked")
              db.revoke(link);
          db.log("disable", db.agentId);
          break;
        case "import":
          importInvite(db, cmd.invite);
          break;
        case "authorize":
          authorize(db, cmd);
          break;
        case "stop":
          stop(db, cmd);
          break;
        case "grant":
        case "revoke": {
          db.bound(cmd.route);
          const link = db.get("links", id(cmd.contactId));
          check(link && link.direction === "in" && link.state !== "revoked", "invalid_contact");
          if (cmd.op === "revoke")
            db.revoke(link);
          else {
            check(link.state === "pending" && link.expires > Date.now(), "invite_expired");
            link.state = "active";
            link.grantVersion = (link.grantVersion ?? 0) + 1;
            db.put("links", link, link.id);
            db.log("grant", link.id, 0, cmd.route);
          }
          break;
        }
        case "remove": {
          const cid = id(cmd.contactId);
          const link = db.get("links", cid);
          check(link && (link.direction === "out" || link.state === "revoked"), "invalid_contact");
          for (const task of db.all("tasks")) {
            if (task.contactId === cid) {
              db.drop("executions", task.id);
              db.drop("tasks", task.id);
            }
          }
          db.drop("links", cid);
          db.log("remove", cid);
          break;
        }
        case "decide":
          decide(db, cmd);
          break;
        case "send":
          queue(db, cmd);
          break;
        case "cancel": {
          const task = db.get("tasks", id(cmd.taskId));
          check(task && task.direction === "out" && !terminal(task.state), "not_cancellable");
          task.cancel = true;
          db.save(task, "cancel_requested");
          break;
        }
        default:
          throw new Error("unsupported_command");
      }
    });
    if (cmd.op === "configure") {
      this.#nextProbe = 0;
      this.#nextOfficialProbe = 0;
      this.#connect();
    }
    if (cmd.op === "sync" || cmd.op === "import" || cmd.op === "export" || cmd.op === "configure" || cmd.op === "send" || cmd.op === "cancel") {
      await Promise.race([this.sync(), Bun.sleep(1500)]);
    }
    return { ...this.snapshot(), ...invite ? { invite } : {} };
  }
  sync() {
    if (!this.#refreshing)
      this.#refreshing = this.#sync().finally(() => {
        this.#refreshing = undefined;
      });
    return this.#refreshing;
  }
  async#sync() {
    if (this.#closed)
      return;
    const db = this.ledger;
    for (const link of db.all("links")) {
      if (link.direction === "in" && link.state === "pending" && link.expires <= Date.now()) {
        db.atomic(() => db.revoke(link));
      }
    }
    if (["official", "auto"].includes(db.get("network")?.mode ?? "") && !this.#hasIntent() && this.#client)
      this.#connect();
    await this.#ensureNetwork();
    if (this.#closed)
      return;
    const client = this.#client;
    if (!client?.connected)
      return;
    let failed = false;
    const peers = db.all("links").filter((link) => link.direction === "out" && link.state !== "revoked");
    const tasks = db.all("tasks").filter((t) => t.direction === "out" && !terminal(t.state));
    const jobs = peers.map((link) => async () => {
      try {
        if (client !== this.#client)
          return;
        const reply = await this.#post(client, link, { op: "pair", ...link.proof ? { proof: link.proof } : {} });
        if (!reply || client !== this.#client)
          return;
        check(reply.agentId === link.agentId && (reply.state === "pending" || reply.state === "active"));
        const name = reply.state === "active" ? stringValue(reply.agent.name, 80) : link.name;
        if (link.state !== reply.state || link.proof || name !== link.name) {
          link.state = reply.state;
          link.name = name;
          delete link.proof;
          db.put("links", link, link.id);
        }
        if (link.state !== "active")
          return;
        for (const work of tasks.filter((t) => t.contactId === link.id)) {
          if (client !== this.#client)
            return;
          try {
            await this.#refresh(client, link, work);
          } catch {
            failed = true;
          }
        }
      } catch {
        failed = true;
      }
    });
    await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, async () => {
      while (jobs.length && client === this.#client)
        await jobs.shift()();
    }));
    if (client === this.#client)
      this.#warning = failed ? "Peer unavailable or update refused. Pending requests stay on this device." : "";
  }
  async#post(client, link, data) {
    const fetchPeer = client.dialFetch(link.engineId, link.publicKey);
    const response = await fetchPeer(p2pOriginOf(link.engineId) + base + link.agentId, {
      method: "POST",
      headers: { "content-type": "application/json", "a2a-version": "1.0" },
      body: JSON.stringify({ ...data, contactId: link.id }),
      signal: AbortSignal.timeout(4500)
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (client === this.#client && response.status === 403 && data.op === "pair") {
        this.ledger.atomic(() => this.ledger.revoke(link));
        return null;
      }
      throw new Error("remote_refused");
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done)
        break;
      if ((size += value.byteLength) > 4 * 1024 * 1024) {
        await reader.cancel();
        throw new Error("response_limit");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  }
  async#refresh(client, link, work) {
    const { pending } = work;
    const method = work.cancel ? work.state === "queued" ? "CancelSubmission" : "CancelTask" : pending ? "SendMessage" : "GetTask";
    const params = method === "CancelSubmission" ? { messageId: pending.messageId } : method === "SendMessage" && pending ? {
      message: {
        role: "ROLE_USER",
        parts: [{ text: pending.text }],
        messageId: pending.messageId,
        contextId: pending.contextId,
        ...pending.taskId ? { taskId: pending.taskId } : {}
      },
      configuration: { returnImmediately: true }
    } : { id: work.id };
    const rpc = { jsonrpc: "2.0", id: randomUUID4(), method, params };
    const reply = await this.#post(client, link, { op: "rpc", rpc });
    if (client !== this.#client || !reply)
      return;
    check(reply.jsonrpc === "2.0" && reply.id === rpc.id);
    const db = this.ledger;
    db.atomic(() => {
      const current = db.get("tasks", work.id);
      if (!current || JSON.stringify(current) !== JSON.stringify(work) || db.get("links", link.id)?.state !== "active")
        return;
      if (method === "CancelSubmission" && reply.result === null) {
        work.state = "cancelled";
        delete work.pending;
        delete work.cancel;
        db.save(work, "cancelled_unsent");
        return;
      }
      const result = method === "SendMessage" ? reply.result.task : reply.result;
      const updated = readTask(result, work);
      if (updated.id !== work.id) {
        check(!db.get("tasks", updated.id), "task_collision");
        db.drop("tasks", work.id);
        db.record(link, pending, updated);
      }
      if (work.revision !== updated.revision || work.pending || work.cancel)
        db.save(updated, "reconciled");
    });
  }
}

// ../voxloom/sdk/pm-link/helper.ts
process.umask(63);
var engine;
var timer;
function stop2() {
  if (timer)
    clearInterval(timer);
  engine?.close();
  process.exit(0);
}
process.on("SIGTERM", stop2);
process.on("SIGINT", stop2);
process.stdout.on("error", stop2);
var lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  let id;
  try {
    if (Buffer.byteLength(line) > 2 * 1024 * 1024)
      throw new Error("oversize");
    const packet = JSON.parse(line);
    if (!engine) {
      if (!isAbsolute(packet.home))
        throw new Error("invalid_profile");
      engine = new PmEngine({ home: packet.home, role: packet.role, legacy: packet.legacy });
      timer = setInterval(() => {
        engine?.sync().catch(() => {});
      }, 15000);
      continue;
    }
    id = packet.id;
    if (!Number.isSafeInteger(id))
      throw new Error("invalid_request");
    if (packet.op === "jobs" || packet.op === "settle") {
      if (engine.ledger.role !== "aerie")
        throw new Error("not_authorized");
      if (packet.op === "settle")
        settle(engine.ledger, packet.taskId, packet.result);
      process.stdout.write(JSON.stringify({ id, jobs: packet.op === "jobs" ? jobs(engine.ledger) : [] }) + `
`);
      continue;
    }
    const snapshot = await engine.call(packet.command);
    const qr = snapshot.invite ? await $toDataURL(snapshot.invite, { margin: 4, scale: 5 }).catch(() => {
      return;
    }) : undefined;
    process.stdout.write(JSON.stringify({ id, snapshot, qr }) + `
`);
  } catch (cause) {
    if (!engine)
      process.exit(1);
    const error = cause instanceof Error && /^[a-z_]{1,64}$/.test(cause.message) ? cause.message : "pm_operation_failed";
    process.stdout.write(JSON.stringify({ id, error }) + `
`);
  }
}
stop2();
