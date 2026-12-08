/**
 * Starter catalogue copied from travelbitholidays.co (Dec 2026).
 * Prices are the website's "starts from, per person" figures. Where the website
 * shows only a price RANGE for a page (Char Dham, Uttarakhand curated, Thailand)
 * the package is seeded with startingPrice 0 = "price to confirm". Every package
 * is seeded with priceConfirmed=false so the team reviews it once in the CRM.
 * Durations marked `assumed: true` were not shown per package on the site.
 */
export interface SeedDay {
  title: string;
  description?: string;
  overnightAt?: string;
  meals?: string;
}
export interface SeedPackage {
  name: string;
  destination: string; // slug
  category: string; // category name
  days: number;
  nights: number;
  price: number; // 0 = to confirm
  tags?: string[];
  highlights?: string[];
  departureCities?: string[];
  packageTypes?: string[];
  isInternational?: boolean;
  assumed?: boolean;
  itinerary?: SeedDay[];
  inclusions?: string[];
  exclusions?: string[];
  season?: string;
}

export const DESTINATIONS = [
  { name: 'Uttarakhand', slug: 'uttarakhand', region: 'UTTARAKHAND_CHAR_DHAM', sortOrder: 1, description: 'Devbhoomi Uttarakhand – hills, wildlife, treks and spiritual towns.' },
  { name: 'Char Dham', slug: 'char-dham', region: 'UTTARAKHAND_CHAR_DHAM', sortOrder: 0, description: 'Char Dham, Do Dham and Kedarnath yatras.' },
  { name: 'Kashmir', slug: 'kashmir', region: 'HIMACHAL_KASHMIR', sortOrder: 3 },
  { name: 'Himachal', slug: 'himachal', region: 'HIMACHAL_KASHMIR', sortOrder: 2 },
  { name: 'Kerala', slug: 'kerala', region: 'SOUTH_ASIA', sortOrder: 4 },
  { name: 'Ayodhya', slug: 'ayodhya', region: 'SOUTH_ASIA', sortOrder: 5 },
  { name: 'Thailand', slug: 'thailand', region: 'SOUTH_EAST_ASIA', sortOrder: 6 },
] as const;

export const CATEGORIES = ['Pilgrimage / Yatra', 'Wildlife', 'Hill Station', 'Adventure / Trek', 'Honeymoon', 'Family', 'Spiritual', 'Beach / International'];
export const DEPARTURE_CITIES = ['Ex-Delhi', 'Ex-Haridwar', 'Ex-Dehradun', 'Mumbai', 'Ahmedabad', 'Kolkata', 'Bangalore'];
export const PACKAGE_TYPES = ['Standard', 'Deluxe 3-Star', 'Luxury 4-Star', 'VIP Darshan'];

const YATRA_INCLUSIONS = [
  'Accommodation on twin/triple sharing in handpicked 3-star hotels / Swiss camps as per itinerary',
  'Daily breakfast and dinner (satvik / Jain meals on request)',
  'Private Innova / Tempo Traveller with oxygen kit for the full route',
  'Driver allowance, tolls, parking and state taxes',
  'Char Dham yatra registration assistance',
  '24/7 yatra concierge',
];
const YATRA_EXCLUSIONS = [
  'Helicopter tickets, VIP darshan passes, pony / palki / doli charges unless mentioned',
  'Lunch, personal expenses, tips and porterage',
  'Any cost due to landslides, roadblocks or weather delays',
  'GST (added in the quotation)',
];
const HOLIDAY_INCLUSIONS = ['Hotel accommodation as per itinerary', 'Daily breakfast', 'Private cab for transfers and sightseeing', 'Driver allowance, tolls and parking'];
const HOLIDAY_EXCLUSIONS = ['Airfare / train fare', 'Lunch and dinner unless mentioned', 'Entry tickets and activity charges', 'Personal expenses', 'GST (added in the quotation)'];
const YATRA_TYPES = ['Standard', 'Deluxe 3-Star', 'Luxury 4-Star', 'VIP Darshan'];
const HOLIDAY_TYPES = ['Standard', 'Deluxe 3-Star', 'Luxury 4-Star'];

const charDhamExHaridwar: SeedDay[] = [
  { title: 'Haridwar → Barkot', description: 'Pickup from Haridwar / Rishikesh, drive via Mussoorie and Kempty Falls to Barkot.', overnightAt: 'Barkot', meals: 'D' },
  { title: 'Barkot → Yamunotri → Barkot', description: 'Drive to Janki Chatti, 6 km trek (pony/palki available) to Yamunotri temple. Holy dip at Surya Kund.', overnightAt: 'Barkot', meals: 'B, D' },
  { title: 'Barkot → Uttarkashi', description: 'Drive to Uttarkashi, visit Kashi Vishwanath temple.', overnightAt: 'Uttarkashi', meals: 'B, D' },
  { title: 'Uttarkashi → Gangotri → Uttarkashi', description: 'Darshan at Gangotri temple; holy dip in the Bhagirathi.', overnightAt: 'Uttarkashi', meals: 'B, D' },
  { title: 'Uttarkashi → Guptkashi / Sitapur', description: 'Long scenic drive via Tehri lake to Guptkashi.', overnightAt: 'Guptkashi', meals: 'B, D' },
  { title: 'Guptkashi → Kedarnath', description: 'Drive to Sonprayag, shared jeep to Gaurikund, 16 km trek (or helicopter) to Kedarnath. Evening aarti.', overnightAt: 'Kedarnath', meals: 'B, D' },
  { title: 'Kedarnath → Guptkashi', description: 'Morning darshan, trek down to Gaurikund and drive to Guptkashi.', overnightAt: 'Guptkashi', meals: 'B, D' },
  { title: 'Guptkashi → Badrinath', description: 'Drive via Chopta and Joshimath to Badrinath. Evening darshan and Tapt Kund.', overnightAt: 'Badrinath', meals: 'B, D' },
  { title: 'Badrinath → Mana → Rudraprayag', description: 'Morning darshan, visit Mana village (Vyas Gufa, Bhim Pul), drive to Rudraprayag.', overnightAt: 'Rudraprayag', meals: 'B, D' },
  { title: 'Rudraprayag → Haridwar', description: 'Drive via Devprayag; drop at Haridwar / Rishikesh.', meals: 'B' },
];

const kedarnath: SeedDay[] = [
  { title: 'Haridwar → Guptkashi', description: 'Drive along the Ganga via Devprayag and Rudraprayag.', overnightAt: 'Guptkashi', meals: 'D' },
  { title: 'Guptkashi → Kedarnath', description: 'Sonprayag → Gaurikund, 16 km trek / pony / helicopter to Kedarnath. Evening aarti.', overnightAt: 'Kedarnath', meals: 'B, D' },
  { title: 'Kedarnath → Guptkashi', description: 'Early morning darshan, return to Guptkashi.', overnightAt: 'Guptkashi', meals: 'B, D' },
  { title: 'Guptkashi → Rishikesh', description: 'Drive back; Ganga aarti at Triveni Ghat if time permits.', overnightAt: 'Rishikesh', meals: 'B, D' },
  { title: 'Rishikesh → Haridwar / Delhi', description: 'Departure after breakfast.', meals: 'B' },
];

const doDham: SeedDay[] = [
  { title: 'Haridwar → Guptkashi', overnightAt: 'Guptkashi', meals: 'D' },
  { title: 'Guptkashi → Kedarnath', description: 'Trek / helicopter to Kedarnath, evening aarti.', overnightAt: 'Kedarnath', meals: 'B, D' },
  { title: 'Kedarnath → Guptkashi', description: 'Morning darshan and return.', overnightAt: 'Guptkashi', meals: 'B, D' },
  { title: 'Guptkashi → Badrinath', description: 'Drive via Joshimath, evening darshan.', overnightAt: 'Badrinath', meals: 'B, D' },
  { title: 'Badrinath → Mana → Rudraprayag', overnightAt: 'Rudraprayag', meals: 'B, D' },
  { title: 'Rudraprayag → Haridwar', meals: 'B' },
];

const yatra = (p: Omit<SeedPackage, 'destination' | 'category'> & { category?: string }): SeedPackage => ({
  destination: 'char-dham',
  category: 'Pilgrimage / Yatra',
  packageTypes: YATRA_TYPES,
  inclusions: YATRA_INCLUSIONS,
  exclusions: YATRA_EXCLUSIONS,
  season: 'May – November (as per temple opening dates)',
  tags: ['VIP DARSHAN', 'OXYGEN KIT', 'SWISS CAMPS'],
  ...p,
});

const uk = (p: Omit<SeedPackage, 'destination'>): SeedPackage => ({ destination: 'uttarakhand', packageTypes: HOLIDAY_TYPES, inclusions: HOLIDAY_INCLUSIONS, exclusions: HOLIDAY_EXCLUSIONS, departureCities: ['Ex-Delhi', 'Ex-Dehradun'], ...p });

export const PACKAGES: SeedPackage[] = [
  // ── Char Dham & Kedarnath ──
  yatra({ name: 'Char Dham Yatra Ex Delhi', days: 11, nights: 10, price: 0, departureCities: ['Ex-Delhi'], highlights: ['Yamunotri, Gangotri, Kedarnath, Badrinath', 'Mana village'], itinerary: [{ title: 'Delhi → Haridwar', description: 'Pickup from Delhi, drive to Haridwar; Har Ki Pauri Ganga aarti.', overnightAt: 'Haridwar', meals: 'D' }, ...charDhamExHaridwar.slice(0, 9), { title: 'Rudraprayag → Delhi', description: 'Drive back to Delhi via Rishikesh.', meals: 'B' }] }),
  yatra({ name: 'Char Dham Yatra Ex Haridwar', days: 10, nights: 9, price: 0, departureCities: ['Ex-Haridwar'], itinerary: charDhamExHaridwar }),
  yatra({ name: 'Char Dham Yatra Ex Dehradun', days: 10, nights: 9, price: 0, departureCities: ['Ex-Dehradun'], assumed: true }),
  yatra({ name: 'Do Dham Yatra (Kedarnath & Badrinath)', days: 6, nights: 5, price: 0, departureCities: ['Ex-Haridwar', 'Ex-Delhi'], itinerary: doDham }),
  yatra({ name: 'Kedarnath Yatra', days: 5, nights: 4, price: 0, departureCities: ['Ex-Haridwar', 'Ex-Delhi'], assumed: true, itinerary: kedarnath, tags: ['KEDARNATH HELICOPTER', 'VIP DARSHAN'] }),
  yatra({ name: 'Kedarnath Yatra Ex Dehradun', days: 4, nights: 3, price: 0, departureCities: ['Ex-Dehradun'], assumed: true }),
  yatra({ name: 'Badrinath & Mana Village Yatra', days: 4, nights: 3, price: 0, departureCities: ['Ex-Haridwar'], assumed: true }),
  yatra({ name: 'Gangotri & Yamunotri Do Dham', days: 6, nights: 5, price: 0, departureCities: ['Ex-Haridwar', 'Ex-Dehradun'], assumed: true }),

  // ── Uttarakhand (home / Tours page – prices shown on the site) ──
  uk({ name: 'Jim Corbett Wildlife Safari', category: 'Wildlife', days: 3, nights: 2, price: 6999, tags: ['4X4 SAFARI', 'JUNGLE RESORT'] }),
  uk({ name: 'Kainchi Dham & Baba Ashram', category: 'Spiritual', days: 3, nights: 2, price: 6499, tags: ['NEEM KAROLI BABA', 'KUMAON'] }),
  uk({ name: 'Nainital Lake Escape & Hills', category: 'Hill Station', days: 4, nights: 3, price: 7999, tags: ['BOATING', 'ROPEWAY'], highlights: ['Bhimtal – Sattal'] }),
  uk({ name: 'Rishikesh & Mussoorie Escapade', category: 'Adventure / Trek', days: 5, nights: 4, price: 8999, tags: ['RAFTING', 'GANGA AARTI'], highlights: ['Kempty Falls'] }),
  uk({ name: 'Auli & Joshimath Snow Paradise', category: 'Hill Station', days: 4, nights: 3, price: 8499, tags: ['ROPEWAY', 'SKIING'] }),
  uk({ name: 'Chopta, Tungnath & Chandrashila', category: 'Adventure / Trek', days: 4, nights: 3, price: 7999, tags: ['TREK'] }),
  uk({ name: 'Valley of Flowers & Hemkund Sahib', category: 'Adventure / Trek', days: 6, nights: 5, price: 12499, tags: ['UNESCO', 'TREK'], season: 'July – September' }),
  uk({ name: 'Haridwar & Rishikesh Weekend', category: 'Spiritual', days: 3, nights: 2, price: 5499, tags: ['GANGA AARTI'], highlights: ['Har Ki Pauri', 'Mansa Devi'] }),
  uk({ name: 'Kausani, Binsar & Almora', category: 'Hill Station', days: 5, nights: 4, price: 9999, tags: ['KUMAON', 'TEA GARDENS'] }),
  // Uttarakhand page (curated) – page shows ₹13,499–₹21,500 without per-package mapping
  uk({ name: 'Sacred Do Dham Kedarnath & Badrinath', category: 'Pilgrimage / Yatra', days: 6, nights: 5, price: 0, packageTypes: YATRA_TYPES }),
  uk({ name: 'Romantic Nainital & Mussoorie', category: 'Honeymoon', days: 6, nights: 5, price: 0 }),
  uk({ name: 'Jim Corbett Jungle Safari & Nainital Lakes', category: 'Wildlife', days: 5, nights: 4, price: 0 }),
  uk({ name: 'Auli Skiing & Chopta Tungnath Trek', category: 'Adventure / Trek', days: 6, nights: 5, price: 0 }),
  uk({ name: 'Rishikesh Ganga Aarti & Rafting', category: 'Adventure / Trek', days: 4, nights: 3, price: 0 }),
  uk({ name: 'Valley of Flowers & Hemkund Sahib Trek', category: 'Adventure / Trek', days: 7, nights: 6, price: 0, season: 'July – September' }),

  // ── Kashmir ── (site: 5D/4N–6D/5N, from ₹19,800)
  ...[
    ['Classic Kashmir Jewels (Gulmarg, Pahalgam & Srinagar)', 'Family', 19800, ['GONDOLA', 'SHIKARA']],
    ['Gulmarg Snow & Gondola Powder Circuit', 'Adventure / Trek', 0, ['GONDOLA', 'SNOW']],
    ['Dal Lake Shikara & Heritage Houseboat Retreat', 'Honeymoon', 0, ['HOUSEBOAT', 'SHIKARA']],
    ['Sonamarg Glaciers & Doodhpathri Secret Meadows', 'Hill Station', 0, []],
    ['Untamed Frontier: Gurez Valley & Razdan Pass', 'Adventure / Trek', 0, ['OFFBEAT']],
    ['Kashmir Great Lakes Alpine Trek (KGL)', 'Adventure / Trek', 0, ['TREK']],
  ].map(
    ([name, category, price, tags]): SeedPackage => ({
      name: name as string,
      destination: 'kashmir',
      category: category as string,
      days: 5,
      nights: 4,
      price: price as number,
      tags: tags as string[],
      assumed: true,
      packageTypes: HOLIDAY_TYPES,
      departureCities: ['Ex-Delhi'],
      inclusions: HOLIDAY_INCLUSIONS,
      exclusions: HOLIDAY_EXCLUSIONS,
    }),
  ),

  // ── Himachal ──
  ...(
    [
      ['Shimla–Manali Grand Circuit', 'Family', 7, 6, 18500, false],
      ['Spiti Valley 4x4 Expedition', 'Adventure / Trek', 9, 8, 32000, false],
      ['Dharamshala–Dalhousie Serenity', 'Hill Station', 6, 5, 14500, false],
      ['Manali Honeymoon Bliss', 'Honeymoon', 5, 4, 0, false],
      ['Shimla Family Delight', 'Family', 5, 4, 0, false],
      ['Jibhi & Jalori Pass Offbeat Retreat', 'Hill Station', 4, 3, 0, false],
      ['Kasol & Kheerganga Trek', 'Adventure / Trek', 4, 3, 0, false],
      ['Lahaul Valley & High Pass Expedition', 'Adventure / Trek', 8, 7, 0, false],
    ] as const
  ).map(([name, category, days, nights, price]): SeedPackage => ({ name, destination: 'himachal', category, days, nights, price, packageTypes: HOLIDAY_TYPES, departureCities: ['Ex-Delhi'], inclusions: HOLIDAY_INCLUSIONS, exclusions: HOLIDAY_EXCLUSIONS })),

  // ── Kerala ──
  { name: 'Classic Kerala Hills & Backwaters', destination: 'kerala', category: 'Family', days: 5, nights: 4, price: 13999, tags: ['HOUSEBOAT', 'MUNNAR'], packageTypes: HOLIDAY_TYPES, inclusions: HOLIDAY_INCLUSIONS, exclusions: HOLIDAY_EXCLUSIONS },
  { name: 'Romantic Kerala Honeymoon Serenade', destination: 'kerala', category: 'Honeymoon', days: 6, nights: 5, price: 0, packageTypes: HOLIDAY_TYPES, inclusions: HOLIDAY_INCLUSIONS, exclusions: HOLIDAY_EXCLUSIONS },
  { name: "Grand God's Own Country Circuit", destination: 'kerala', category: 'Family', days: 7, nights: 6, price: 0, packageTypes: HOLIDAY_TYPES, inclusions: HOLIDAY_INCLUSIONS, exclusions: HOLIDAY_EXCLUSIONS },
  { name: 'Wayanad Rainforest & Wildlife Escape', destination: 'kerala', category: 'Wildlife', days: 4, nights: 3, price: 0, assumed: true, packageTypes: HOLIDAY_TYPES, inclusions: HOLIDAY_INCLUSIONS, exclusions: HOLIDAY_EXCLUSIONS },

  // ── Ayodhya ──
  { name: '1-Day Ayodhya Divya Darshan Express', destination: 'ayodhya', category: 'Spiritual', days: 1, nights: 0, price: 0, tags: ['RAM MANDIR'] },
  { name: 'Ayodhya Dham Sampoorna Yatra (2N/3D)', destination: 'ayodhya', category: 'Spiritual', days: 3, nights: 2, price: 0 },
  { name: 'Ayodhya Sugam Sewa – Senior Citizen & Divyangjan Special (2N/3D)', destination: 'ayodhya', category: 'Spiritual', days: 3, nights: 2, price: 0, tags: ['SENIOR CARE', 'WHEELCHAIR'] },
  { name: 'Ayodhya Mahatmya & Full Heritage Immersion (3N/4D)', destination: 'ayodhya', category: 'Spiritual', days: 4, nights: 3, price: 0 },

  // ── Thailand ── (site shows ₹28,999–₹52,999 without per-package mapping)
  ...(
    [
      ['Phuket & Krabi', 'Beach / International', 7, 6],
      ['Bangkok & Pattaya', 'Beach / International', 6, 5],
      ['Phuket + Krabi + Bangkok', 'Beach / International', 8, 7],
      ['Koh Samui & Krabi Honeymoon', 'Honeymoon', 7, 6],
      ['Chiang Mai & Chiang Rai', 'Beach / International', 6, 5],
      ['Luxury Phuket Private Pool Villa', 'Honeymoon', 6, 5],
    ] as const
  ).map(([name, category, days, nights]): SeedPackage => ({
    name,
    destination: 'thailand',
    category,
    days,
    nights,
    price: 0,
    isInternational: true,
    packageTypes: HOLIDAY_TYPES,
    inclusions: ['Hotel accommodation with breakfast', 'Airport transfers', 'Sightseeing tours as per itinerary'],
    exclusions: ['International airfare (quoted separately)', 'Thailand visa / VOA fees', 'Lunch and dinner', 'GST and TCS (added in the quotation)'],
  })),
];

export const MESSAGE_TEMPLATES = [
  {
    key: 'first_response',
    name: 'First response (welcome)',
    channel: 'WHATSAPP',
    category: 'Sales',
    body: 'Namaste {{customerName}} 🙏 Thank you for your enquiry ({{enquiryCode}}) with {{companyName}} for {{packageName}}. I am {{consultantName}}, your travel consultant. May I know your travel dates, number of travellers and departure city so I can share the best options?',
  },
  {
    key: 'package_details',
    name: 'Package details',
    channel: 'WHATSAPP',
    category: 'Sales',
    body: 'Namaste {{customerName}}, here are the details for {{packageName}}. Our packages include handpicked stays, a private vehicle with oxygen kit and 24/7 concierge. Shall I prepare a customised quotation for your dates ({{travelDate}})?',
  },
  {
    key: 'quotation',
    name: 'Quotation',
    channel: 'WHATSAPP',
    category: 'Sales',
    body: 'Namaste {{customerName}}, please find your quotation for {{packageName}} – total {{total}}.\nView / download: {{link}}\nValid till {{validUntil}}. Reply here for any changes. – {{consultantName}}, {{companyName}}',
  },
  {
    key: 'payment_link',
    name: 'Payment link',
    channel: 'WHATSAPP',
    category: 'Accounts',
    body: 'Namaste {{customerName}}, please pay {{amount}} for {{tour}} ({{bookingCode}}) using this secure link: {{link}}\nYou will receive a receipt immediately after payment.',
  },
  {
    key: 'booking_confirmation',
    name: 'Booking confirmation / voucher',
    channel: 'WHATSAPP',
    category: 'Operations',
    body: 'Namaste {{customerName}}, your booking {{bookingCode}} for {{tour}} starting {{startDate}} is confirmed ✅ Your travel voucher is attached. Pickup: {{pickupPoint}} at {{pickupTime}}. Our 24/7 helpline: 1800-8890-379.',
  },
  {
    key: 'pre_departure',
    name: 'Pre-departure checklist',
    channel: 'WHATSAPP',
    category: 'Operations',
    body: 'Namaste {{customerName}}, your {{tour}} starts on {{startDate}}. Checklist: original photo ID for every traveller, yatra registration, warm clothes and rain jacket, personal medicines, comfortable walking shoes. Pickup: {{pickupPoint}} at {{pickupTime}}. Have a blessed journey! 🙏',
  },
  {
    key: 'feedback_request',
    name: 'Feedback request',
    channel: 'WHATSAPP',
    category: 'Post-trip',
    body: 'Namaste {{customerName}}, thank you for travelling with TravelBit Holidays on {{tour}}! 🙏 Please take 30 seconds to rate your experience: {{link}}',
  },
  {
    key: 'quotation_email',
    name: 'Quotation (email)',
    channel: 'EMAIL',
    category: 'Sales',
    subject: 'Your TravelBit Holidays quotation – {{packageName}}',
    body: 'Dear {{customerName}},\n\nThank you for choosing TravelBit Holidays. Please find attached your quotation for {{packageName}} ({{total}}). You can also view it online: {{link}}\n\nThe quotation is valid till {{validUntil}}.\n\nWarm regards,\n{{consultantName}}\nTravelBit Holidays Pvt. Ltd.\nToll free 1800-8890-379',
  },
];
