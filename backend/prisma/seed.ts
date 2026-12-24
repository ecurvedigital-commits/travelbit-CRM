/**
 * PRODUCTION-SAFE BASE SEED (idempotent – safe to re-run).
 * Creates: roles & permissions, destinations, categories, departure cities,
 * package types, the website package catalogue, website form registry,
 * message templates, the first Super Admin (if no users exist) and a website
 * API key (printed once). Contains NO demo customers or enquiries.
 */
import 'dotenv/config';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient, type RoleKey, type Region, type Channel } from '@prisma/client';
import { PERMISSIONS, ROLE_PERMISSIONS, ROLE_LABELS } from '../src/config/permissions';
import { BUILTIN_FORMS } from '../src/services/formMapping';
import { CATEGORIES, DEPARTURE_CITIES, DESTINATIONS, MESSAGE_TEMPLATES, PACKAGES, PACKAGE_TYPES } from './data/catalogue';
import { SYSTEM_RULES, seedAutomationDefaults } from '../src/services/automation/seedDefaults';
import { AUTOMATION_TEMPLATES } from '../src/services/automation/templates';

const prisma = new PrismaClient();
const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);

async function main() {
  // Roles & permissions
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    await prisma.permission.upsert({ where: { key }, create: { key, description }, update: { description } });
  }
  const perms = await prisma.permission.findMany();
  for (const key of Object.keys(ROLE_PERMISSIONS) as RoleKey[]) {
    const role = await prisma.role.upsert({ where: { key }, create: { key, name: ROLE_LABELS[key] }, update: { name: ROLE_LABELS[key] } });
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    await prisma.rolePermission.createMany({
      data: ROLE_PERMISSIONS[key].map((p) => ({ roleId: role.id, permissionId: perms.find((x) => x.key === p)!.id })),
    });
  }
  console.log('✓ roles & permissions');

  // Lookups
  for (const d of DESTINATIONS) {
    await prisma.destination.upsert({ where: { slug: d.slug }, create: { ...d, region: d.region as Region }, update: {} });
  }
  for (const name of CATEGORIES) await prisma.packageCategory.upsert({ where: { name }, create: { name, slug: slugify(name) }, update: {} });
  for (const [i, name] of DEPARTURE_CITIES.entries()) await prisma.departureCity.upsert({ where: { name }, create: { name, sortOrder: i }, update: {} });
  for (const [i, name] of PACKAGE_TYPES.entries()) await prisma.packageType.upsert({ where: { name }, create: { name, sortOrder: i }, update: {} });
  console.log('✓ destinations, categories, departure cities, package types');

  // Catalogue (only creates missing packages – never overwrites edits made in the CRM)
  const dests = await prisma.destination.findMany();
  const cats = await prisma.packageCategory.findMany();
  const cities = await prisma.departureCity.findMany();
  const types = await prisma.packageType.findMany();
  let created = 0;
  for (const p of PACKAGES) {
    const slug = slugify(p.name);
    if (await prisma.package.findUnique({ where: { slug } })) continue;
    const notes = [
      p.price === 0 ? 'Website shows only a price range for this page – enter the confirmed starting price.' : 'Starting price copied from the website – confirm before quoting.',
      p.assumed ? 'Duration not listed per package on the website – please confirm.' : '',
    ]
      .filter(Boolean)
      .join(' ');
    await prisma.package.create({
      data: {
        name: p.name,
        slug,
        destinationId: dests.find((d) => d.slug === p.destination)!.id,
        categoryId: cats.find((c) => c.name === p.category)?.id,
        days: p.days,
        nights: p.nights,
        startingPrice: p.price,
        priceConfirmed: false,
        description: notes,
        tags: p.tags ?? [],
        highlights: p.highlights ?? [],
        inclusions: p.inclusions ?? [],
        exclusions: p.exclusions ?? [],
        season: p.season,
        isInternational: !!p.isInternational,
        departureCities: { connect: (p.departureCities ?? []).map((n) => ({ id: cities.find((c) => c.name === n)!.id })) },
        packageTypes: { connect: (p.packageTypes ?? []).map((n) => ({ id: types.find((t) => t.name === n)!.id })) },
        itineraryDays: { create: (p.itinerary ?? []).map((d, i) => ({ dayNumber: i + 1, ...d })) },
      },
    });
    created++;
  }
  console.log(`✓ package catalogue (${created} new, ${PACKAGES.length - created} already present)`);

  // Website form registry
  for (const f of BUILTIN_FORMS) {
    await prisma.websiteForm.upsert({
      where: { formKey: f.formKey },
      create: { formKey: f.formKey, name: f.name, pageUrl: f.pageUrl, kind: f.kind, defaultDestination: f.defaultDestination, fieldMap: {} },
      update: {},
    });
  }
  console.log('✓ website form registry');

  for (const t of MESSAGE_TEMPLATES) {
    await prisma.messageTemplate.upsert({ where: { key: t.key }, create: { ...t, channel: t.channel as Channel }, update: {} });
  }
  console.log('✓ message templates');

  // Built-in automation rules + templates (create-only: never overwrites toggles / edits made in the CRM)
  const auto = await seedAutomationDefaults(prisma);
  console.log(`✓ automation rules (${SYSTEM_RULES.length} built-in, ${auto.rules} new; ${AUTOMATION_TEMPLATES.length} templates)`);

  // First Super Admin
  if ((await prisma.user.count()) === 0) {
    const email = (process.env.SEED_ADMIN_EMAIL || 'admin@travelbitholidays.co.in').toLowerCase();
    const password = process.env.SEED_ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url') + '1a';
    const role = await prisma.role.findUniqueOrThrow({ where: { key: 'SUPER_ADMIN' } });
    await prisma.user.create({ data: { name: process.env.SEED_ADMIN_NAME || 'Super Admin', email, passwordHash: await bcrypt.hash(password, 12), roleId: role.id, acceptsLeads: false } });
    console.log(`✓ Super Admin created: ${email}  (password from SEED_ADMIN_PASSWORD${process.env.SEED_ADMIN_PASSWORD ? '' : ': ' + password}) – change it after first login`);
  }

  // Website API key for travelbitholidays.co
  if ((await prisma.website.count()) === 0) {
    const key = `tbk_${crypto.randomBytes(24).toString('base64url')}`;
    await prisma.website.create({ data: { name: 'travelbitholidays.co', domain: 'travelbitholidays.co', keyPrefix: key.slice(0, 10), apiKeyHash: crypto.createHash('sha256').update(key).digest('hex') } });
    console.log(`✓ Website API key (shown once – put it in the website snippet): ${key}`);
  }
  console.log('Base seed complete. Enter Char Dham opening/closing dates under Settings → Yatra seasons.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
