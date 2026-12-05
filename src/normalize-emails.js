const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']); // same fix as the other scripts

const { connectToDatabase, disconnectFromDatabase } = require('./lib/mongoose');
const Member = require('./models/member.model');

const apply = process.argv.includes('--apply');

(async () => {
  await connectToDatabase();

  const members = await Member.find({ email: { $exists: true, $nin: [null, ''] } })
    .select('fullName email')
    .lean();

  const byLower = new Map();
  members.forEach((member) => {
    const key = member.email.trim().toLowerCase();
    byLower.set(key, [...(byLower.get(key) || []), member]);
  });

  const duplicates = [...byLower.values()].filter((list) => list.length > 1);
  const toFix = members.filter((member) => {
    const lower = member.email.trim().toLowerCase();
    return member.email !== lower && byLower.get(lower).length === 1;
  });

  console.log(`Emails to make lowercase: ${toFix.length}`);
  toFix.forEach((m) => console.log(`  ${m.fullName}: "${m.email}" -> "${m.email.trim().toLowerCase()}"`));

  console.log(`Same email used by more than one member (fix by hand): ${duplicates.length}`);
  duplicates.forEach((list) =>
    console.log('  ' + list.map((m) => `${m.fullName} <${m.email}>`).join('  |  '))
  );

  if (apply && toFix.length > 0) {
    await Member.bulkWrite(
      toFix.map((m) => ({
        updateOne: {
          filter: { _id: m._id },
          update: { $set: { email: m.email.trim().toLowerCase() } }
        }
      }))
    );
    console.log('Changes applied.');
  } else if (!apply) {
    console.log('Dry run only. Add --apply to save the changes.');
  }

  await disconnectFromDatabase();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});