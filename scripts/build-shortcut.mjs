#!/usr/bin/env node
/**
 * Build the signed Outlay SMS webhook shortcut template.
 *
 * iOS 15+ only imports Apple-signed (.shortcut / AEA1) files, and signing
 * requires macOS `shortcuts sign`. This script generates a binary plist, signs
 * it, and writes the signed file to public/shortcuts/outlay-sms.shortcut.
 *
 * The API token is an import question (never embedded), because signed
 * shortcuts are stored in readable form by Apple/iCloud.
 *
 * Usage:
 *   node scripts/build-shortcut.mjs [baseUrl] [--mode anyone|people-who-know-me]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const args = process.argv.slice(2);
let mode = 'anyone';
let baseUrl = 'https://outlay.arihant.workers.dev';
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === '--mode') {
    mode = args[++index] ?? mode;
  } else if (!args[index].startsWith('--')) {
    baseUrl = args[index];
  }
}
baseUrl = baseUrl.replace(/\/+$/, '');
if (!/^https:\/\/[^/]+$/i.test(baseUrl)) {
  throw new Error('baseUrl must be an https origin, for example https://outlay.example.workers.dev');
}
if (mode !== 'anyone' && mode !== 'people-who-know-me') {
  throw new Error('mode must be "anyone" or "people-who-know-me"');
}

const OBJ = '\uFFFC';
const ITEM_TEXT = 0;
const ITEM_DICT = 1;

const TOKEN_UUID = 'A1000001-0000-4000-8000-000000000001';
const LOCATION_UUID = 'A1000001-0000-4000-8000-000000000002';
const LATITUDE_UUID = 'A1000001-0000-4000-8000-000000000003';
const LONGITUDE_UUID = 'A1000001-0000-4000-8000-000000000004';
const HTTP_UUID = 'A1000001-0000-4000-8000-000000000005';

const tokens = (...pieces) => {
  const parts = [];
  const attachmentsByRange = {};
  let offset = 0;
  for (const piece of pieces) {
    if (typeof piece === 'string') {
      parts.push(piece);
      offset += piece.length;
    } else {
      attachmentsByRange[`{${offset}, 1}`] = piece;
      parts.push(OBJ);
      offset += 1;
    }
  }
  const value = { string: parts.join('') };
  if (Object.keys(attachmentsByRange).length > 0) value.attachmentsByRange = attachmentsByRange;
  return { Value: value, WFSerializationType: 'WFTextTokenString' };
};

const attachment = (ref) => ({ Value: ref, WFSerializationType: 'WFTextTokenAttachment' });
const dictField = (items) => ({
  Value: { WFDictionaryFieldValueItems: items },
  WFSerializationType: 'WFDictionaryFieldValue',
});
const entry = (key, value) => ({
  WFItemType: ITEM_TEXT,
  WFKey: tokens(key),
  WFValue: typeof value === 'string' ? tokens(value) : value,
});
const nestedDictEntry = (key, items) => ({
  WFItemType: ITEM_DICT,
  WFKey: tokens(key),
  WFValue: {
    Value: {
      Value: { WFDictionaryFieldValueItems: items },
      WFSerializationType: 'WFDictionaryFieldValue',
    },
    WFSerializationType: 'WFDictionaryFieldValue',
  },
});
const action = (identifier, params = {}) => ({
  WFWorkflowActionIdentifier: identifier,
  WFWorkflowActionParameters: params,
});

const currentDateIso = tokens({
  Type: 'CurrentDate',
  Aggrandizements: [
    {
      Type: 'WFDateFormatVariableAggrandizement',
      WFDateFormatStyle: 'ISO 8601',
      WFISO8601IncludeTime: true,
    },
  ],
});
const shortcutInput = tokens({ Type: 'ExtensionInput' });
const tokenOutput = tokens({ Type: 'ActionOutput', OutputUUID: TOKEN_UUID, OutputName: 'Text' });

const actions = [
  action('is.workflow.actions.comment', {
    WFCommentActionText:
      'Posts the incoming SMS to Outlay. Configure the API token when importing. ' +
      'Create a Message automation and run this shortcut with the message as Shortcut Input.',
  }),
  action('is.workflow.actions.gettext', {
    UUID: TOKEN_UUID,
    WFTextActionText: tokens(''),
  }),
  action('is.workflow.actions.getcurrentlocation', {
    UUID: LOCATION_UUID,
    Accuracy: 'Best',
  }),
  action('is.workflow.actions.properties.locations', {
    UUID: LATITUDE_UUID,
    WFContentItemPropertyName: 'Latitude',
    WFInput: attachment({
      Type: 'ActionOutput',
      OutputUUID: LOCATION_UUID,
      OutputName: 'Current Location',
    }),
  }),
  action('is.workflow.actions.properties.locations', {
    UUID: LONGITUDE_UUID,
    WFContentItemPropertyName: 'Longitude',
    WFInput: attachment({
      Type: 'ActionOutput',
      OutputUUID: LOCATION_UUID,
      OutputName: 'Current Location',
    }),
  }),
  action('is.workflow.actions.downloadurl', {
    UUID: HTTP_UUID,
    WFURL: `${baseUrl}/v1/messages`,
    WFHTTPMethod: 'POST',
    WFHTTPHeaders: dictField([
      entry('Authorization', tokens('Bearer ', tokenOutput)),
      entry('Content-Type', 'application/json'),
      entry('Accept', 'application/json'),
    ]),
    WFHTTPBodyType: 'JSON',
    WFJSONValues: dictField([
      entry('sender', 'iPhone Shortcut'),
      entry('body', shortcutInput),
      entry('timestamp', currentDateIso),
      nestedDictEntry('location', [
        entry(
          'latitude',
          tokens({ Type: 'ActionOutput', OutputUUID: LATITUDE_UUID, OutputName: 'Latitude' }),
        ),
        entry(
          'longitude',
          tokens({ Type: 'ActionOutput', OutputUUID: LONGITUDE_UUID, OutputName: 'Longitude' }),
        ),
      ]),
    ]),
  }),
];

const workflow = {
  WFWorkflowClientVersion: '2607.1.6',
  WFWorkflowMinimumClientVersion: 900,
  WFWorkflowMinimumClientVersionString: '900',
  WFWorkflowIcon: {
    WFWorkflowIconStartColor: 4282601983,
    WFWorkflowIconGlyphNumber: 61440,
  },
  WFWorkflowImportQuestions: [
    {
      WFWorkflowImportQuestionActionIndex: 1,
      WFWorkflowImportQuestionParameterKey: 'WFTextActionText',
      WFWorkflowImportQuestionCategory: 'Parameter',
      WFWorkflowImportQuestionText:
        'Paste your Outlay API token (create one in Outlay → Agents → Create token)',
    },
  ],
  WFWorkflowTypes: ['NCWidget', 'WatchKit'],
  WFWorkflowInputContentItemClasses: [
    'WFAppStoreAppContentItem',
    'WFArticleContentItem',
    'WFContactContentItem',
    'WFDateContentItem',
    'WFEmailAddressContentItem',
    'WFGenericFileContentItem',
    'WFImageContentItem',
    'WFiTunesProductContentItem',
    'WFLocationContentItem',
    'WFDCMapsLinkContentItem',
    'WFAVAssetContentItem',
    'WFPDFContentItem',
    'WFPhoneNumberContentItem',
    'WFRichTextContentItem',
    'WFSafariWebPageContentItem',
    'WFStringContentItem',
    'WFURLContentItem',
  ],
  WFWorkflowHasOutputFallback: false,
  WFWorkflowHasShortcutInputVariables: true,
  WFQuickActionSurfaces: [],
  WFWorkflowActions: actions,
};

const escapeXml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

function xmlValue(value, indent = '') {
  const pad = `${indent}\t`;
  if (typeof value === 'string') return `<string>${escapeXml(value)}</string>`;
  if (typeof value === 'number') {
    return Number.isInteger(value) ? `<integer>${value}</integer>` : `<real>${value}</real>`;
  }
  if (typeof value === 'boolean') return value ? '<true/>' : '<false/>';
  if (Array.isArray(value)) {
    if (value.length === 0) return '<array/>';
    return `<array>\n${value.map((item) => `${pad}${xmlValue(item, pad)}`).join('\n')}\n${indent}</array>`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) return '<dict/>';
    return `<dict>\n${entries
      .map(([key, item]) => `${pad}<key>${escapeXml(key)}</key>\n${pad}${xmlValue(item, pad)}`)
      .join('\n')}\n${indent}</dict>`;
  }
  throw new Error(`Unsupported plist value: ${String(value)}`);
}

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${xmlValue(workflow)}
</plist>
`;

const tempDir = mkdtempSync(join(tmpdir(), 'outlay-shortcut-'));
try {
  const xmlPath = join(tempDir, 'shortcut.xml');
  const binaryPath = join(tempDir, 'Shortcut.shortcut');
  const outputPath = join(root, 'public', 'shortcuts', 'outlay-sms.shortcut');
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(xmlPath, xml, 'utf8');
  execFileSync('plutil', ['-convert', 'binary1', xmlPath, '-o', binaryPath], { stdio: 'pipe' });
  execFileSync('shortcuts', ['sign', '--mode', mode, '--input', binaryPath, '--output', outputPath], {
    stdio: 'pipe',
  });
  const signed = readFileSync(outputPath);
  if (signed.subarray(0, 4).toString('ascii') !== 'AEA1') {
    throw new Error('signed output is not an AEA1 shortcut');
  }
  console.log(`Built ${outputPath} (${signed.length} bytes, mode=${mode}, baseUrl=${baseUrl})`);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
