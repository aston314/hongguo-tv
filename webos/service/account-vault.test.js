'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'), os=require('os'), path=require('path');
const account=require('./account');
test('local account vault preserves distinct profiles and never returns credentials',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hg-vault-test-'));
  try {
    const a=account({dataDir:dir,requestBuffer:()=>Promise.reject(new Error('offline'))});
    a.sync=()=>Promise.resolve(a.status());
    a.state.profile={uid:'123',name:'A',phone:'+86****12'}; a.state.session.token='secret-A'; a.save();
    a.switchProfile('');
    a.state.profile={uid:'456',name:'B'}; a.state.session.token='secret-B'; a.save();
    a.switchProfile('123'); assert.equal(a.state.session.token,'secret-A');
    assert.equal(a.status().profiles.length,2);
    assert(!JSON.stringify(a.status()).includes('secret-'));
    assert.throws(()=>a.forgetProfile('123'),/账号/);
    a.switchProfile('456'); assert.equal(a.state.session.token,'secret-B');
    a.forgetProfile('123'); assert.equal(a.status().profiles.length,1);
    a.logout(); assert.equal(a.status().profiles.length,0);
    assert.equal(fs.statSync(path.join(dir,'account-profiles.json')).mode & 0o777,0o600);
    a.close();
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
