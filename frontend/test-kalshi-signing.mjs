import test from 'node:test';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {signKalshiHeaders,normalizePrivateKeyPem} from './api/_kalshi.ts';
const msgFor=h=>Buffer.from(h['KALSHI-ACCESS-TIMESTAMP']+'GET/trade-api/v2/portfolio/balance');
test('RSA keys are signed with RSA-PSS SHA-256 (what Kalshi verifies), not PKCS#1 v1.5',()=>{
  const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
  for(const pem of [privateKey.export({type:'pkcs8',format:'pem'}),privateKey.export({type:'pkcs1',format:'pem'})]){
    const h=signKalshiHeaders('GET','/trade-api/v2/portfolio/balance?x=1','key',String(pem));
    const sig=Buffer.from(h['KALSHI-ACCESS-SIGNATURE'],'base64');
    assert.equal(crypto.verify('sha256',msgFor(h),{key:publicKey,padding:crypto.constants.RSA_PKCS1_PSS_PADDING,saltLength:32},sig),true);
    assert.equal(crypto.verify('sha256',msgFor(h),publicKey,sig),false);
  }
});
test('Ed25519 keys still sign and verify',()=>{
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
  const h=signKalshiHeaders('GET','/portfolio/balance','key',String(privateKey.export({type:'pkcs8',format:'pem'})));
  assert.equal(crypto.verify(null,msgFor(h),publicKey,Buffer.from(h['KALSHI-ACCESS-SIGNATURE'],'base64')),true);
});
test('PEM with literal \\n escapes and RSA headers is accepted unchanged',()=>{
  const {privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
  const pem=String(privateKey.export({type:'pkcs1',format:'pem'}));
  assert.equal(normalizePrivateKeyPem(pem.replace(/\n/g,'\\n')).trim(),pem.trim());
  assert.doesNotThrow(()=>crypto.createPrivateKey(normalizePrivateKeyPem(pem.replace(/\n/g,'\\n'))));
});
