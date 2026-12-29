const fs = require('fs');
const path = require('path');

const localStatePath = 'C:\\Users\\Itive Peace Ufuoma\\AppData\\Local\\Google\\Chrome\\User Data\\Local State';
const localStateContent = fs.readFileSync(localStatePath, 'utf8');
const localState = JSON.parse(localStateContent);

console.log('Profile info_cache:');
console.log(JSON.stringify(localState.profile?.info_cache, null, 2));

if (localState.profile && localState.profile.info_cache) {
  for (const [key, value] of Object.entries(localState.profile.info_cache)) {
    if (value && value.gaia_name) {
      console.log(`\nProfile key: ${key}`);
      console.log(`  gaia_name: ${value.gaia_name}`);
      console.log(`  name: ${value.name}`);
    }
  }
}