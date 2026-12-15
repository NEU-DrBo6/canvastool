// Gives the browser modules the globals they expect.
import JSZip from 'jszip';
import { DOMParser as XmlDomParser } from '@xmldom/xmldom';

globalThis.JSZip = JSZip;

// Make well-formedness errors throw, like a browser reports <parsererror>.
globalThis.DOMParser = class {
  parseFromString(text, type) {
    return new XmlDomParser({
      onError: (level, msg) => { if (level !== 'warning') throw new Error(msg); },
    }).parseFromString(text, type);
  }
};

export { JSZip };
