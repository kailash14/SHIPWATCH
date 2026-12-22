// Creates the Android project and asks for the camera. Run by "npm run android".
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const sh = (c) => execSync(c, { stdio: 'inherit' });
if (!existsSync('android')) sh('npx cap add android');
sh('npx cap sync android');
const file = 'android/app/src/main/AndroidManifest.xml';
let xml = readFileSync(file, 'utf8');
if (!xml.includes('permission.CAMERA')) {
  xml = xml.replace('</manifest>', '    <uses-permission android:name="android.permission.CAMERA" />\n    <uses-feature android:name="android.hardware.camera" android:required="false" />\n</manifest>');
  writeFileSync(file, xml);
}
