import { expect, test } from '@playwright/test';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';

test('Chrome xác minh chữ ký của passkey do trình xác thực ảo tạo', async ({ baseURL, context, page }) => {
  if (!baseURL) throw new Error('Playwright baseURL is required');
  const url = new URL(baseURL);
  url.hostname = 'localhost';
  const origin = url.origin;
  const rpID = 'localhost';
  await page.goto(origin);
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const virtual = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  try {
    const regOptions = await generateRegistrationOptions({
      rpID, rpName: 'WorkSync test', userName: 'passkey@example.test',
      attestationType: 'none', supportedAlgorithmIDs: [-7],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
    });
    const registration = await page.evaluate(async config => {
      const options = PublicKeyCredential.parseCreationOptionsFromJSON(config);
      const credential = await navigator.credentials.create({ publicKey: options }) as PublicKeyCredential | null;
      if (!credential) throw new Error('No credential');
      return credential.toJSON();
    }, regOptions) as RegistrationResponseJSON;
    const verified = await verifyRegistrationResponse({
      response: registration, expectedChallenge: regOptions.challenge, expectedOrigin: origin,
      expectedRPID: rpID, requireUserVerification: true,
    });
    expect(verified.verified).toBe(true);
    const credential = verified.registrationInfo?.credential;
    if (!credential) throw new Error('Registration info missing');
    const authOptions = await generateAuthenticationOptions({
      rpID, userVerification: 'required', allowCredentials: [{ id: credential.id }],
    });
    const asserted = await page.evaluate(async config => {
      const options = PublicKeyCredential.parseRequestOptionsFromJSON(config);
      const response = await navigator.credentials.get({ publicKey: options }) as PublicKeyCredential | null;
      if (!response) throw new Error('No assertion');
      return response.toJSON();
    }, authOptions) as AuthenticationResponseJSON;
    const authentication = await verifyAuthenticationResponse({
      response: asserted, expectedChallenge: authOptions.challenge, expectedOrigin: origin, expectedRPID: rpID,
      credential, requireUserVerification: true,
    });
    expect(authentication.verified).toBe(true);
    expect(authentication.authenticationInfo.userVerified).toBe(true);
  } finally {
    await cdp.send('WebAuthn.removeVirtualAuthenticator', virtual);
  }
});

