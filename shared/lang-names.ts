// English names of every ISO 639-1 language (shared/lang-catalog.ts), for the title menu's "More languages" picker and the server's
// release-name search. Intl.DisplayNames is asked first (its names are the platform's); this table answers where it has none (headless
// Chromium, older TV web views name only some). Kept out of lang-catalog so the first page load doesn't carry it.

const NAMES = 'aa:Afar|ab:Abkhazian|af:Afrikaans|ak:Akan|am:Amharic|ar:Arabic|an:Aragonese|as:Assamese|av:Avaric|ae:Avestan|ay:Aymara|az:Azerbaijani|ba:Bashkir|bm:Bambara|be:Belarusian|bn:Bengali|bi:Bislama|bo:Tibetan|bs:Bosnian|br:Breton|bg:Bulgarian|ca:Catalan|cs:Czech|ch:Chamorro|ce:Chechen|cu:Church Slavic|cv:Chuvash|kw:Cornish|co:Corsican|cr:Cree|cy:Welsh|da:Danish|de:German|dv:Divehi|dz:Dzongkha|el:Greek|en:English|eo:Esperanto|et:Estonian|eu:Basque|ee:Ewe|fo:Faroese|fa:Persian|fj:Fijian|fi:Finnish|fr:French|fy:Western Frisian|ff:Fula|gd:Scottish Gaelic|ga:Irish|gl:Galician|gv:Manx|gn:Guarani|gu:Gujarati|ht:Haitian Creole|ha:Hausa|sh:Serbo-Croatian|he:Hebrew|hz:Herero|hi:Hindi|ho:Hiri Motu|hr:Croatian|hu:Hungarian|hy:Armenian|ig:Igbo|io:Ido|ii:Sichuan Yi|iu:Inuktitut|ie:Interlingue|ia:Interlingua|id:Indonesian|ik:Inupiaq|is:Icelandic|it:Italian|jv:Javanese|ja:Japanese|kl:Kalaallisut|kn:Kannada|ks:Kashmiri|ka:Georgian|kr:Kanuri|kk:Kazakh|km:Khmer|ki:Kikuyu|rw:Kinyarwanda|ky:Kyrgyz|kv:Komi|kg:Kongo|ko:Korean|kj:Kuanyama|ku:Kurdish|lo:Lao|la:Latin|lv:Latvian|li:Limburgish|ln:Lingala|lt:Lithuanian|lb:Luxembourgish|lu:Luba-Katanga|lg:Ganda|mh:Marshallese|ml:Malayalam|mr:Marathi|mk:Macedonian|mg:Malagasy|mt:Maltese|mn:Mongolian|mi:Maori|ms:Malay|my:Burmese|na:Nauru|nv:Navajo|nr:South Ndebele|nd:North Ndebele|ng:Ndonga|ne:Nepali|nl:Dutch|nn:Norwegian Nynorsk|nb:Norwegian Bokmål|no:Norwegian|ny:Chichewa|oc:Occitan|oj:Ojibwa|or:Odia|om:Oromo|os:Ossetian|pa:Punjabi|pi:Pali|pl:Polish|pt:Portuguese|ps:Pashto|qu:Quechua|rm:Romansh|ro:Romanian|rn:Rundi|ru:Russian|sg:Sango|sa:Sanskrit|si:Sinhala|sk:Slovak|sl:Slovenian|se:Northern Sami|sm:Samoan|sn:Shona|sd:Sindhi|so:Somali|st:Southern Sotho|es:Spanish|sq:Albanian|sc:Sardinian|sr:Serbian|ss:Swati|su:Sundanese|sw:Swahili|sv:Swedish|ty:Tahitian|ta:Tamil|tt:Tatar|te:Telugu|tg:Tajik|tl:Tagalog|th:Thai|ti:Tigrinya|to:Tongan|tn:Tswana|ts:Tsonga|tk:Turkmen|tr:Turkish|tw:Twi|ug:Uyghur|uk:Ukrainian|ur:Urdu|uz:Uzbek|ve:Venda|vi:Vietnamese|vo:Volapük|wa:Walloon|wo:Wolof|xh:Xhosa|yi:Yiddish|yo:Yoruba|za:Zhuang|zh:Chinese|zu:Zulu';

let table: Map<string, string> | undefined;
let dn: Intl.DisplayNames | null | undefined;

/** a language's English name ('hi' -> 'Hindi'); the code in capitals when nothing knows it */
export function langName(code: string): string {
  const c = code.toLowerCase();
  if (dn === undefined) {
    try {
      dn = new Intl.DisplayNames(['en'], { type: 'language' });
    } catch {
      dn = null;
    }
  }
  try {
    const n = dn?.of(c);
    if (n && n.toLowerCase() !== c) return n;
  } catch {
    /* not a code Intl knows */
  }
  table ??= new Map(NAMES.split('|').map((x) => x.split(':') as [string, string]));
  return table.get(c) ?? code.toUpperCase();
}

// other names people type for a language (platforms differ: Chrome calls tl "Filipino", bn "Bangla"; live check 14 Dec)
const ALSO: Record<string, string> = {
  bn: 'Bangla', ca: 'Valencian', dv: 'Maldivian', el: 'Hellenic', es: 'Castilian', fa: 'Farsi', gd: 'Gaelic', ht: 'Creole',
  km: 'Cambodian', ky: 'Kirghiz', my: 'Myanmar', nb: 'Bokmal', nn: 'Nynorsk', ny: 'Chewa Nyanja', or: 'Oriya', pa: 'Panjabi',
  ps: 'Pushto', si: 'Sinhalese', sl: 'Slovene', tl: 'Filipino Pilipino', ug: 'Uighur', zh: 'Mandarin Cantonese',
};

/** every name a language is known by, lower case without accents, for the picker's Find */
export function langSearchText(code: string): string {
  const c = code.toLowerCase();
  table ??= new Map(NAMES.split('|').map((x) => x.split(':') as [string, string]));
  const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return fold([langName(c), table.get(c) ?? '', ALSO[c] ?? ''].join(' '));
}
