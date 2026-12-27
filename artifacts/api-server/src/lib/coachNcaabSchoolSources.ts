/** Season-specific, audited school athletics schedule URLs and the official opponent
 * domains linked from those schedules. Unknown domains/games fail closed. Reviewed
 * 2026-12-27; no automatic web discovery, arbitrary URLs or prior-season reuse. */
export type SchoolSource = { scheduleUrl:string; title:string; sportPath:string; seasonPath:string; opponents:Record<string,string> };
export const SCHOOL_SEASON_YEAR = 2027;
export const SCHOOL_SOURCES:Record<string,SchoolSource> = {
  "110031": {
    "scheduleUrl": "https://benuredhawks.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - Benedictine University Mesa",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "Stanton University": "stantonelks.com",
      "Warner Pacific University (Ore.)": "wpuknights.com",
      "Justice College": "www.justicecollege.org",
      "Park University Gilbert (AZ)": "www.gilbert.parkathletics.com",
      "#13 Eastern Oregon University": "www.eousports.com",
      "#17 The College of Idaho": "www.yoteathletics.com",
      "Life Pacific": "www.lpuwarriors.com",
      "Westcliff University": "www.westcliffathletics.com",
      "Grace University (Cali.)": "www.graceuathletics.com",
      "#4 Morningside University (Iowa)": "www.msidemustangs.com",
      "Northern New Mexico College": "nnmceagles.com"
    }
  },
  "118": {
    "scheduleUrl": "https://hopkinssports.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - Johns Hopkins University Athletics",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "Marymount": "marymountsaints.com",
      "York": "www.ycpspartans.com",
      "New York University": "www.gonyuathletics.com",
      "#14 Tufts": "gotuftsjumbos.com",
      "Redlands": "www.goredlands.com",
      "Ohio Wesleyan": "www.battlingbishops.com",
      "Swarthmore": "www.swarthmoreathletics.com",
      "Notre Dame (MD)": "www.notredamegators.com",
      "Lehman": "www.lehmanathletics.com"
    }
  },
  "123362": {
    "scheduleUrl": "https://uftlathletics.com/sports/mens-basketball/schedule/26-27-season",
    "title": "26-27 Season Men's Basketball Schedule - University of Fort Lauderdale",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "26-27 Season",
    "opponents": {
      "Florida Polytechnic University": "floridapoly.edu",
      "South Florida Bible College": "sfbc.edu",
      "Baptist University of Florida": "bufeagles.com",
      "Stillman College": "gostillman.com",
      "Lynn University": "www.lynnfightingknights.com",
      "URBE": "urbeuniversity.edu",
      "Florida Memorial University": "fmuathletics.com",
      "Trinity Baptist College": "trinityeagles.com",
      "Southeastern University": "www.seufire.com",
      "Ave Maria University": "avemariagyrenes.com",
      "Florida National University": "fnusports.com",
      "Dakota Wesleyan University": "dwuathletics.com"
    }
  },
  "128342": {
    "scheduleUrl": "https://notredamegators.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - Notre Dame of Maryland University Athletics",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "Delaware": "www.bluehens.com",
      "#3 Hood College": "www.hoodathletics.com",
      "McDaniel": "www.mcdanielathletics.com",
      "Stevenson": "gomustangsports.com",
      "Alvernia": "athletics.alvernia.edu",
      "#15 Roanoke": "roanokemaroons.com",
      "Vassar": "www.vassarathletics.com",
      "Howard": "hubison.com",
      "St. Mary's": "www.smcmathletics.com",
      "Penn College": "pctwildcats.com",
      "Johns Hopkins": "www.hopkinssports.com",
      "Goucher": "athletics.goucher.edu",
      "Immaculata": "www.gomightymacs.com",
      "Washington (Md.)": "washingtoncollegesports.com"
    }
  },
  "128531": {
    "scheduleUrl": "https://robertsredhawks.com/sports/mens-basketball/schedule/2026-2027",
    "title": "2026-2027 Men's Basketball Schedule - Roberts Wesleyan University Athletics",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-2027",
    "opponents": {
      "Kent State University (Exhibition)": "www.kentstatesports.com",
      "Gannon University (at Daemen Tournament)": "www.gannonsports.com",
      "Saint Michael's College (at Daemen Tournament)": "www.smcathletics.com",
      "Holy Family University": "athletics.holyfamily.edu",
      "Mansfield University": "gomounties.com",
      "Lock Haven University": "golhu.com",
      "Molloy University": "www.molloylions.com",
      "Mercy University": "www.mercyathletics.com",
      "Clarion University": "www.clariongoldeneagles.com"
    }
  },
  "14632": {
    "scheduleUrl": "https://mcdanielathletics.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - McDaniel College",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "Elizabethtown": "www.etownbluejays.com",
      "Notre Dame (MD)": "www.notredamegators.com",
      "UMBC": "umbcretrievers.com",
      "Shenandoah": "www.suhornets.com",
      "Penn State Berks": "www.psuberksathletics.com",
      "Mount Aloysius": "mountieathletics.com",
      "Immaculata": "www.gomightymacs.com",
      "Central Penn": "www.centralpennknights.com"
    }
  },
  "2064": {
    "scheduleUrl": "https://bethelathletics.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - Bethel University (TN)",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "St. Thomas University (Fla.)": "www.stubobcats.com",
      "St. Mary-Woods": "www.smwc.edu",
      "Ave Maria University": "avemariagyrenes.com",
      "Welch": "www.welch.edu",
      "Midway University (Ky.)": "www.gomidwayeagles.com",
      "West Virginia University Institute of Technology": "www.goldenbearathletics.com",
      "Louisiana State University Alexandria": "www.lsuagenerals.com",
      "Florida College": "www.wearefc.com",
      "Blue Mountain Christian": "bmcusports.com",
      "Arkansas Baptist": "www.abcbuffaloes.com",
      "Dalton State (GA)": "dsroadrunners.com",
      "Crowleys Ridge College": "www.crcpioneers.com",
      "Crowley's Ridge": "www.crcpioneers.com"
    }
  },
  "2355": {
    "scheduleUrl": "https://lynchburgsports.com/sports/mbball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - University of Lynchburg",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "Pfeiffer": "www.gofalconsports.com",
      "LaGrange": "www.lagrangepanthers.com",
      "Covenant (Ga.)": "athletics.covenant.edu",
      "Alvernia": "athletics.alvernia.edu",
      "Averett": "www.averettcougars.com",
      "Bridgewater": "www.bridgewatereagles.com",
      "William Peace": "gopeacepacers.com",
      "St. Mary's (Md.)": "www.smcmathletics.com",
      "Virginia University of Lynchburg": "athletics.vul.edu",
      "Methodist": "www.mumonarchs.com"
    }
  },
  "2370": {
    "scheduleUrl": "https://utsfirehawks.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - The University of Tennessee Southern",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "Oakwood University": "www.oakwood.edu",
      "Reinhardt University": "www.reinhardteagles.com",
      "Bryan College (Tenn.)": "www.bryanlions.com",
      "#13 Ave Maria University": "avemariagyrenes.com",
      "Saint Mary-of-the-Woods College": "www.smwc.edu",
      "Faulkner University (Ala.)": "www.faulknereagles.com",
      "Crowley's Ridge College": "www.crcpioneers.com",
      "Dalton State College": "dsroadrunners.com",
      "#21 Life University": "www.liferunningeagles.com",
      "Point University": "skyhawkathletics.com",
      "William Carey University (Miss.)": "www.careyathletics.com",
      "University of Mobile (Ala.)": "www.umobilerams.com",
      "Blue Mountain Christian University (Miss.)": "bmcusports.com"
    }
  },
  "2866": {
    "scheduleUrl": "https://gogeoducks.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - Evergreen",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "University of Alaska Anchorage": "www.goseawolves.com",
      "University of Hawaii at Hilo": "www.hiloathletics.com",
      "Willamette University": "wubearcats.com",
      "Pacific Lutheran University": "golutes.com",
      "Linfield University": "golinfieldwildcats.com",
      "Southern Oregon University": "www.souraiders.com",
      "Oregon Tech": "oregontechowls.com",
      "Portland State University": "www.goviks.com",
      "Central Washington University": "www.wildcatsports.com",
      "Northwest University": "nueagles.com",
      "Warner Pacific University": "wpuknights.com",
      "Western Washington University": "www.wwuvikings.com"
    }
  },
  "2879": {
    "scheduleUrl": "https://govaliants.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - Manhattanville University Athletics",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "Mitchell College": "mitchellathletics.com",
      "Kean University": "www.keanathletics.com",
      "Western Connecticut State": "www.wcsuathletics.com",
      "Penn State Brandywine": "www.psubrandywineathletics.com",
      "Brooklyn College": "www.brooklyncollegeathletics.com",
      "Utica University": "www.ucpioneers.com",
      "SUNY Cobleskill": "fightingtigers.cobleskill.edu",
      "John Jay College": "www.johnjayathletics.com",
      "No. 10 Wesleyan University": "athletics.wesleyan.edu",
      "University of Mount Saint Vincent": "umsvathletics.com"
    }
  },
  "2880": {
    "scheduleUrl": "https://mbuspartans.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - MBU Athletics",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "Mission University": "gopatriotathletics.com",
      "University of Health Sciences & Pharmacy in St. Louis": "www.eutecticsports.com",
      "(RV) Grand View University": "www.gvvikings.com",
      "MidAmerica Nazarene University": "www.mnusports.com",
      "Clarke University": "www.clarkepride.com",
      "Missouri Valley University": "www.valleywillroll.com",
      "Southeastern University": "www.seufire.com",
      "William Woods University (Mo.)": "www.wwuowls.com",
      "Park University (MO)": "www.parkathletics.com",
      "Baker University (Kan.)": "www.bakerwildcats.com",
      "Friends University (Kan.)": "www.friendsathletics.com",
      "Hesston College": "www.hesston.edu"
    }
  },
  "2920": {
    "scheduleUrl": "https://umobilerams.com/sports/mbball/schedule/2026-2027",
    "title": "2026-2027 Men's Basketball Schedule - University of Mobile",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-2027",
    "opponents": {
      "Louisiana State University Alexandria": "www.lsuagenerals.com",
      "Pensacola Christian College": "www.pcceagles.com",
      "Cumberland University (Tenn.)": "www.gocumberlandathletics.com",
      "Georgetown College (Ky.)": "www.georgetowncollegeathletics.com",
      "Loyola University (La.)": "www.loyolawolfpack.com",
      "Xavier University of Louisiana (La.)": "xulagold.com",
      "Faulkner University (Ala.)": "www.faulknereagles.com",
      "Southeastern University": "www.seufire.com",
      "Brewton-Parker Christian University": "bpcathletics.com",
      "Abraham Baldwin Agricultural College": "athletics.abac.edu",
      "Blue Mountain Christian University": "bmcusports.com",
      "University of Tennessee Southern": "utsfirehawks.com",
      "William Carey University (Miss.)": "www.careyathletics.com"
    }
  },
  "2945": {
    "scheduleUrl": "https://gofalconsports.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - Pfeiffer University",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "Guilford": "www.guilfordquakers.com",
      "Lynchburg": "www.lynchburgsports.com",
      "Sewanee": "www.sewaneetigers.com",
      "Johnson & Wales (RI)": "www.jwuathletics.com",
      "Regent": "regentroyals.com",
      "#15 Christopher Newport": "www.cnusports.com",
      "Johnson & Wales (N.C.)": "charlotte.jwuathletics.com",
      "Averett": "www.averettcougars.com"
    }
  },
  "3242": {
    "scheduleUrl": "https://ciurams.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - Columbia International University Athletics",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "No. 18 Georgia Gwinnett College": "www.grizzlyathletics.com",
      "College of Coastal Georgia": "www.coastalgeorgiasports.com",
      "Coastal Carolina University": "www.goccusports.com",
      "Dalton State College": "dsroadrunners.com",
      "Charleston Southern University": "www.csusports.com",
      "Paine College": "www.paineathletics.com",
      "Georgia College": "www.gcsubobcats.com",
      "No. 20 University of Pikeville": "www.gopcbears.com",
      "Montreat College (N.C.)": "www.montreatcavaliers.com",
      "Truett McConnell University": "tmbears.com",
      "Columbia College (S.C.)": "www.gokoalas.com",
      "Crowleys Ridge College": "www.crcpioneers.com",
      "Milligan University": "milliganbuffs.com",
      "Spartanburg Methodist College": "www.gosmcpioneers.com",
      "Reinhardt University": "www.reinhardteagles.com"
    }
  },
  "3245": {
    "scheduleUrl": "https://tmbears.com/sports/mens-basketball/schedule/2026-2027",
    "title": "2026-2027 Men's Basketball Schedule - Truett McConnell University Athletics",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-2027",
    "opponents": {
      "Talladega College": "www.talladegatornadoes.com",
      "Voorhees University": "voorhees.edu",
      "University of Toccoa Falls": "www.tfcathletics.com",
      "(RV) Faulkner University": "www.faulknereagles.com",
      "Baptist University of Florida": "bufeagles.com",
      "Bryan College": "www.bryanlions.com",
      "Johnson University": "www.johnsonroyals.com",
      "Tennessee Wesleyan University": "www.twcbulldogs.com",
      "Columbia International University": "www.ciuathletics.com",
      "Reinhardt University": "www.reinhardteagles.com",
      "Morris College": "www.morris.edu",
      "Union Commonwealth": "www.ucbulldogs.com",
      "Columbia College": "www.gokoalas.com",
      "Webber International University": "www.webberathletics.com",
      "(RV) Warner University": "www.warnerroyals.com"
    }
  },
  "429": {
    "scheduleUrl": "https://www.cairnhighlanders.com/sports/mens-basketball/schedule/2026-2027",
    "title": "2026-2027 Men's Basketball Schedule - Cairn University Athletics",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-2027",
    "opponents": {
      "Penn St. Hazleton": "athletics.hn.psu.edu",
      "Montclair State University": "www.montclairathletics.com",
      "Grove City College": "athletics.gcc.edu",
      "Geneva College (Pa.)": "athletics.geneva.edu",
      "Haverford College": "haverfordathletics.com",
      "Marymount University": "marymountsaints.com",
      "Swarthmore College": "www.swarthmoreathletics.com",
      "Penn St. Brandywine": "www.brandywine.psu.edu",
      "Penn St. Schuylkill": "www.psuschuylkillathletics.com",
      "Gallaudet University": "gallaudetbison.com",
      "Mount Saint Mary College (NY)": "www.msmcknights.com",
      "Centenary University (New Jersey)": "www.centenarycyclones.com"
    }
  },
  "53": {
    "scheduleUrl": "https://floridatechsports.com/sports/mens-basketball/schedule/2026-27",
    "title": "2026-27 Men's Basketball Schedule - Florida Tech Panthers",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-27",
    "opponents": {
      "Flagler College": "www.flaglerathletics.com",
      "Valdosta State University": "www.vstateblazers.com",
      "Edward Waters University": "ewutigerpride.com",
      "Lynn University": "www.lynnfightingknights.com",
      "Georgia Southwestern State University": "www.gswcanes.com",
      "Auburn University Montgomery (Ala.)": "www.aumathletics.com",
      "Albany State University": "www.asugoldenrams.com",
      "Eckerd College": "www.eckerdtritons.com",
      "Florida Southern College": "www.fscmocs.com",
      "University of Tampa": "www.tampaspartans.com",
      "#4 Nova Southeastern University": "www.nsusharks.com",
      "#17 Dallas Baptist": "dbupatriots.com",
      "RV Lake Superior State University": "lssulakers.com"
    }
  },
  "606": {
    "scheduleUrl": "https://stubobcats.com/sports/mens-basketball/schedule",
    "title": "2026-2027 Men's Basketball Schedule - St. Thomas University Athletics",
    "sportPath": "/sports/mens-basketball",
    "seasonPath": "2026-2027",
    "opponents": {
      "Bethel University (Tenn.)": "www.bethelathletics.com",
      "#2 Freed-Hardeman University": "gofhulions.com",
      "Georgia Gwinnett Georgia": "ggcathletics.com",
      "Dalton State College": "dsroadrunners.com",
      "Florida College": "www.wearefc.com",
      "Warner University": "warnerroyals.com",
      "RV Indiana University Kokomo": "www.iukcougars.com",
      "University of Rio Grande (Ohio)": "www.rioredstorm.com",
      "Georgia Southern - East Georgia Campus": "gogoldeneagles.com",
      "Faulkner University": "faulknereagles.com",
      "Brewton Parker College": "bpcuathletics.com",
      "Webber International University": "webberathletics.com",
      "RV Bethel University (Ind.)": "www.bupilots.com",
      "Dakota Wesleyan University": "www.dwuathletics.com"
    }
  }
};
