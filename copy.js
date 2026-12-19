// copy.mjs — reči koje aplikacija izgovara: nazivi tehnika i tekstovi pravila.
// Pravila se pozivaju po ključu (rule id) iz analysis.mjs; ovde nema logike.

/** Landmark indices (MediaPipe Pose, 33 tačke). L = leva strana tela, R = desna. */
export const J = {
  nose: 0,
  shoulder: { L: 11, R: 12 }, elbow: { L: 13, R: 14 }, wrist: { L: 15, R: 16 },
  hip: { L: 23, R: 24 }, knee: { L: 25, R: 26 }, ankle: { L: 27, R: 28 },
  heel: { L: 29, R: 30 }, toe: { L: 31, R: 32 },
};

export const DRILLS = [
  { id: 'free', label: 'Slobodno', hint: 'Sam prepoznajem udarce' },
  { id: 'straight', label: 'Direkti', hint: 'Prednji i zadnji direkt' },
  { id: 'hook', label: 'Kroše', hint: 'Svaki zamah rukom računam kao kroše' },
  { id: 'front_kick', label: 'Front kik', hint: 'Svaki udarac nogom računam kao front kik' },
  { id: 'round_kick', label: 'Kružni', hint: 'Lou, midl i haj kik' },
];

export const STANCES = [
  { id: 'auto', label: 'Sam prepoznaj' },
  { id: 'orthodox', label: 'Leva napred' },
  { id: 'southpaw', label: 'Desna napred' },
];

export const STANCE_NAME = { orthodox: 'ortodoks, leva napred', southpaw: 'južnjak, desna napred' };

/** Naziv jednog udarca, npr. "Prednji direkt", "Kroše zadnjom", "Lou kik prednjom". */
export function eventName(ev) {
  const limb = ev.lead ? 'prednjom' : 'zadnjom';
  switch (ev.kind) {
    case 'jab': return 'Prednji direkt';
    case 'cross': return 'Zadnji direkt';
    case 'hook': return `Kroše ${limb}`;
    case 'front_kick': return `Front kik ${limb}`;
    case 'round_kick': return `${ev.level === 'low' ? 'Lou kik' : ev.level === 'high' ? 'Haj kik' : 'Midl kik'} ${limb}`;
    case 'spin_kick': return `Udarac iz okreta ${limb}`;
    case 'punch': return `Udarac ${limb} rukom`;
    default: return `Udarac nogom ${limb}`;
  }
}

/** Množina za zbirne redove ("12 prednjih direkata"). Oblik: [1, 2–4, 5+]. */
export const KIND_PLURAL = {
  jab: ['prednji direkt', 'prednja direkta', 'prednjih direkata'],
  cross: ['zadnji direkt', 'zadnja direkta', 'zadnjih direkata'],
  hook: ['kroše', 'krošea', 'krošea'],
  front_kick: ['front kik', 'front kika', 'front kikova'],
  round_kick: ['kružni udarac', 'kružna udarca', 'kružnih udaraca'],
  kick: ['udarac nogom', 'udarca nogom', 'udaraca nogom'],
  spin_kick: ['udarac iz okreta', 'udarca iz okreta', 'udaraca iz okreta'],
  punch: ['udarac rukom', 'udarca rukom', 'udaraca rukom'],
};
export const KIND_SHORT = {
  jab: 'Prednji direkt', cross: 'Zadnji direkt', hook: 'Kroše',
  front_kick: 'Front kik', round_kick: 'Kružni udarac', kick: 'Udarac nogom', spin_kick: 'Udarac iz okreta', punch: 'Udarac rukom',
};

/** Srpska množina: plural(5, ['udarac','udarca','udaraca']) → "udaraca". */
export function plural(n, forms) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b === 1) return forms[0];
  if (b >= 2 && b <= 4) return forms[1];
  return forms[2];
}

/**
 * Pravila. Svako ima:
 *   title  – kratko ime greške (naslov kartice i čip uz udarac)
 *   chip   – još kraće, za čip u listi udaraca
 *   cue    – ispravka, onako kako bi je trener doviknuo iz ugla
 *   why    – zašto je važno (jedna rečenica)
 *   drill  – vežba za sledeći trening
 *   measure(value, target) – šta je izmereno, za prikaz uz udarac (može vratiti '')
 *   weight – 3 ozbiljno, 2 srednje, 1 sitnica
 *   shout  – dve-tri reči koje trener dovikne uživo (za glasovnu poruku)
 */
const deg = (v) => `${Math.round(v)}°`;
const ms = (v) => `${(Math.round(v * 100) / 100).toFixed(2).replace('.', ',')} s`;
const pct = (v) => `${Math.round(v)} %`;

export const RULES = {
  guard_other: {
    weight: 3,
    shout: 'Gard',
    title: 'Druga ruka pada dok udaraš',
    chip: 'pao gard',
    cue: 'Dok jedna ruka udara, druga ostaje zalepljena za bradu.',
    why: 'Svaki udarac sa spuštenom drugom rukom ostavlja glavu otvorenu za kontru.',
    drill: 'Direkti jednom rukom, 3 × 1 min po strani: druga šaka sve vreme dodiruje jagodicu. Ako se odlepi, ponavljaš seriju.',
    measure: () => 'šaka druge ruke spala ispod linije ramena',
  },
  return_low: {
    weight: 3,
    shout: 'Vrati ruku',
    title: 'Ruku vraćaš nisko',
    chip: 'nizak povratak',
    cue: 'Ruka se vraća istim putem kojim je otišla, pravo na bradu.',
    why: 'Ruka koja posle udarca padne ka stomaku ostavlja glavu nepokrivenu baš kad protivnik uzvraća.',
    drill: 'Direkti uz konopac ili ivicu stola u visini grudi, 3 × 20: ruka ide i vraća se iznad linije, bez dodira.',
    measure: () => 'šaka posle udarca spala ispod linije ramena',
  },
  return_slow: {
    weight: 2,
    shout: 'Brže nazad',
    title: 'Sporo vraćaš ruku u gard',
    chip: 'spor povratak',
    cue: 'Udarac je gotov tek kad je šaka opet na bradi. Vuci je nazad brže nego što je otišla.',
    why: 'Ruka koja ostane napolju je meta i ne može da blokira.',
    drill: 'Dupli direkt u senci, 3 × 1 min: drugi udarac kreće tek kad se prvi vrati na bradu. Ritam „tak-tak“, bez pauze napolju.',
    measure: (v) => `povratak ${ms(v)}`,
  },
  extension: {
    weight: 2,
    shout: 'Do kraja',
    title: 'Direkt ne ide do kraja',
    chip: 'kratak direkt',
    cue: 'Pruži ruku skoro do kraja i gurni rame ka bradi. Lakat ne zaključavaj.',
    why: 'Kratak direkt gubi domet i snagu, pa moraš da priđeš bliže nego što treba.',
    drill: 'Direkti na zid sa odstojanja ispružene ruke, 3 × 15 po strani, polako: pesnica dodirne zid tek kad je ruka gotovo prava.',
    measure: (v, t) => `lakat ${deg(v)}, cilj preko ${deg(t)}`,
  },
  rotation: {
    weight: 2,
    shout: 'Okreni kuk',
    title: 'Zadnji direkt bez rotacije',
    chip: 'bez rotacije',
    cue: 'Zadnji direkt kreće iz stopala: okreni zadnju petu, pa kuk i rame idu zajedno sa rukom.',
    why: 'Bez okreta kuka udaraš samo rukom, a snaga zadnjeg direkta dolazi iz nogu i trupa.',
    drill: 'Zadnji direkt sa rukama na bradi i bez opružanja ruke, 3 × 15: samo okret pete, kuka i ramena. Tek onda dodaj ruku.',
    measure: (v, t) => `ramena okrenuta ${deg(v)}, cilj preko ${deg(t)}`,
  },
  hook_elbow: {
    weight: 2,
    shout: 'Lakat gore',
    title: 'Lakat nisko kod krošea',
    chip: 'nizak lakat',
    cue: 'Podigni lakat u visinu ramena, podlaktica ide paralelno s podom.',
    why: 'Kroše sa spuštenim laktom klizi naviše i pogađa slabije, a rame ti ne štiti bradu.',
    drill: 'Kroše u usporenom tempu ispred ogledala, 3 × 12 po strani: zaustavi se u tački pogotka i proveri da su šaka, lakat i rame u istoj visini.',
    measure: (v, t) => `nadlaktica podignuta ${deg(v)}, cilj preko ${deg(t)}`,
  },
  hook_angle: {
    weight: 1,
    shout: 'Skrati kroše',
    title: 'Kroše previše otvoren',
    chip: 'širok kroše',
    cue: 'Drži lakat pod oko 90° i okreni se celim telom, ne zamahuj rukom.',
    why: 'Širok zamah je spor i protivnik ga vidi izdaleka.',
    drill: 'Kroše na džak sa blizine, 3 × 1 min: stani toliko blizu da ruka ne može da se ispruži.',
    measure: (v, t) => `lakat ${deg(v)}, cilj ispod ${deg(t)}`,
  },
  guard_kick: {
    weight: 3,
    shout: 'Gard',
    title: 'Gard pada kod udarca nogom',
    chip: 'pao gard',
    cue: 'Kod udarca nogom suprotna ruka ostaje na bradi. Ruka sa strane noge sme da zamahne, ali se odmah vraća.',
    why: 'Dok si na jednoj nozi ne možeš da se izmakneš, pa te čuva samo ruka na bradi.',
    drill: 'Udarci nogom uza zid, 3 × 10 po nozi: suprotnom rukom drži se za uvo tokom celog udarca.',
    measure: () => 'šaka spala ispod linije ramena',
  },
  spin_arms: {
    weight: 2,
    shout: 'Skupi ruke',
    title: 'Ruke ti se šire u okretu',
    chip: 'raširene ruke',
    cue: 'U okretu drži šake uz bradu i grudi. Okret kreće iz glave i kukova, ne iz zamaha rukama.',
    why: 'Raširene ruke usporavaju okret, najavljuju udarac i ostavljaju glavu otvorenu dok si okrenut leđima.',
    drill: 'Okret bez udarca, 3 × 10: šake na slepoočnicama, okreni glavu, nađi metu pogledom i stani u stav. Zatim isto sa udarcem, 3 × 8.',
    measure: (v) => `obe ruke opružene ${ms(v)} tokom okreta`,
  },
  kick_extension: {
    weight: 2,
    shout: 'Opruži nogu',
    title: 'Noga se ne opruža do kraja',
    chip: 'savijena noga',
    cue: 'U trenutku pogotka noga je gotovo prava. Udaraj kroz metu, ne do nje.',
    why: 'Savijena noga skraćuje domet i prenosi manje snage.',
    drill: 'Udarac u četiri takta, 3 × 8 po nozi: koleno gore, opruži, vrati koleno, spusti. Na „opruži“ zadrži sekundu.',
    measure: (v, t) => `koleno ${deg(v)}, cilj preko ${deg(t)}`,
  },
  chamber: {
    weight: 2,
    shout: 'Koleno gore',
    title: 'Koleno ne ide gore pre front kika',
    chip: 'nisko koleno',
    cue: 'Prvo koleno visoko ka grudima, pa tek onda ispruži nogu, kao da gaziš napred.',
    why: 'Bez podignutog kolena front kik ide odozdo naviše i sklizne, umesto da gurne pravo.',
    drill: 'Podizanje kolena uza zid, 3 × 12 po nozi: koleno do visine kuka, zadrži sekundu, pa ispruži.',
    measure: () => 'butina ostala ispod horizontale',
  },
  hip_turn: {
    weight: 2,
    shout: 'Okreni kuk',
    title: 'Kuk ne okrećeš do kraja',
    chip: 'bez okreta kuka',
    cue: 'Okreni se na prstima stajne noge tako da peta gleda ka meti, kuk ide preko.',
    why: 'Kružni udarac bez okreta kuka je šamar nogom: pogađa stopalom umesto potkolenicom i nema težinu tela iza sebe.',
    drill: 'Okret bez udarca, 3 × 15 po strani: iz stava okreni stajnu petu ka meti i izbaci kuk, koleno samo podigni. Držeći se za zid.',
    measure: (v, t) => `noga okrenuta ${deg(v)}, cilj preko ${deg(t)}`,
  },
  support_knee: {
    weight: 1,
    shout: 'Savij stajnu nogu',
    title: 'Stajna noga zaključana',
    chip: 'ukočena stajna',
    cue: 'Blago savij koleno stajne noge.',
    why: 'Ispravljeno koleno ne amortizuje, pa lakše gubiš ravnotežu i trpi zglob.',
    drill: 'Balans na jednoj nozi sa blago savijenim kolenom, 3 × 30 s po nozi, pa isto uz spore udarce.',
    measure: (v) => `koleno stajne noge ${deg(v)}`,
  },
  return_kick: {
    weight: 2,
    shout: 'Brže nazad',
    title: 'Sporo vraćaš nogu',
    chip: 'spor povratak',
    cue: 'Nogu vrati istim putem i odmah stani u stav. Ne ostavljaj je u vazduhu i ne padaj napred.',
    why: 'Noga koja visi posle udarca je poklon za hvatanje i kontru.',
    drill: 'Udarac pa korak nazad u stav, 3 × 10 po nozi: broji „jedan“ na pogodak i „dva“ kad su oba stopala na podu.',
    measure: (v) => `povratak ${ms(v)}`,
  },
  lean: {
    weight: 1,
    shout: 'Uspravi se',
    title: 'Previše se naginješ',
    chip: 'jak nagib',
    cue: 'Drži grudi što uspravnije. Naginji se samo koliko visina udarca traži.',
    why: 'Što više padaš unazad, to manje težine ide u udarac i sporije se vraćaš u stav.',
    drill: 'Udarci u visini kuka uz stolicu kao oslonac, 3 × 10: trup ostaje gotovo uspravan.',
    measure: (v, t) => `trup nagnut ${deg(v)}, granica ${deg(t)}`,
  },
  idle_guard_lead: {
    weight: 3,
    shout: 'Ruke gore',
    title: 'Prednja ruka ti pada između udaraca',
    chip: 'prednja ruka nisko',
    cue: 'Šake su u visini jagodica i kad ne udaraš.',
    why: 'Kad se umoriš, prvo padaju ruke. Tada dolaze udarci koje ne vidiš.',
    drill: 'Poslednjih 30 s svake runde radi samo kretanje sa visokim gardom, bez udaraca.',
    measure: (v) => `${pct(v)} vremena ispod linije ramena`,
  },
  idle_guard_rear: {
    weight: 3,
    shout: 'Ruke gore',
    title: 'Zadnja ruka ti pada između udaraca',
    chip: 'zadnja ruka nisko',
    cue: 'Zadnja šaka stoji na bradi kao da držiš telefon na uvu.',
    why: 'Zadnja ruka čuva bradu od krošea, najčešćeg nokaut udarca.',
    drill: 'Runda senke sa zadnjom šakom na jagodici: sme da ode samo kad udara i odmah se vraća.',
    measure: (v) => `${pct(v)} vremena ispod linije ramena`,
  },
  stance_narrow: {
    weight: 2,
    shout: 'Raširi stav',
    title: 'Stav ti je preuzak',
    chip: 'uzak stav',
    cue: 'Stopala u širini ramena, prednje za korak ispred zadnjeg.',
    why: 'Na uskom stavu svaki jači udarac te izbaci iz ravnoteže.',
    drill: 'Kretanje u stavu duž linije na podu, 3 × 1 min: stopala nikad na istoj liniji i nikad spojena.',
    measure: (v) => `${pct(v)} vremena stopala preblizu`,
  },
  stance_wide: {
    weight: 1,
    shout: 'Skrati stav',
    title: 'Stav ti je preširok',
    chip: 'širok stav',
    cue: 'Skrati stav za pola stope. Treba da možeš da podigneš prednju nogu bez prebacivanja težine.',
    why: 'Iz preširokog stava sporo se krećeš i teško udaraš nogom.',
    drill: 'Iz stava podigni prednje koleno bez naginjanja unazad, 3 × 10. Ako ne ide, stav je predug.',
    measure: (v) => `${pct(v)} vremena stopala predaleko`,
  },
  knees_locked: {
    weight: 1,
    shout: 'Savij kolena',
    title: 'Stojiš na ispravljenim kolenima',
    chip: 'ukočena kolena',
    cue: 'Blago savij kolena, težina na prednjem delu stopala.',
    why: 'Sa zaključanim kolenima kasniš i u napadu i u izmicanju.',
    drill: 'Preskakanje vijače ili lagano poskakivanje u stavu, 3 × 1 min.',
    measure: (v) => `${pct(v)} vremena kolena skoro prava`,
  },
};

/** Upozorenja o kvalitetu snimka (meta.warnings iz analize). */
export const WARNINGS = {
  low_coverage: 'U velikom delu snimka nisam video celo telo. Proveri da si ceo u kadru, od glave do stopala.',
  legs_hidden: 'Noge se na snimku slabo vide, pa stav i udarce nogom nisam mogao da ocenim. I ocene udaraca rukom su tada manje pouzdane.',
  low_fps: 'Analiza je uhvatila malo sličica u sekundi, pa su brzi udarci možda promakli. Probaj model „Brzo“ ili kraći snimak.',
  stance_unsure: 'Nisam siguran koja ti je noga napred. Izaberi stav ručno pre sledeće analize.',
  no_strikes: 'Nisam prepoznao nijedan udarac. Stani tako da ti se vidi celo telo, po mogućstvu u poluprofilu, i udaraj punom amplitudom.',
  short_clip: 'Snimak je vrlo kratak. Za pouzdaniju sliku snimi bar 30 sekundi.',
};
