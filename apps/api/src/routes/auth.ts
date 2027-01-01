import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Services } from '../app.js';
import { requireHumanAuth } from '../http/auth-plugin.js';
import { clearedCookie, sessionCookie } from '../http/cookies.js';
import { changePasswordBody, connectCodeBody, connectCodeExchangeBody, idParams, loginLocksSeenBody, inviteBody, loginBody, refreshBody, registerBody,
  totpDisableBody, totpEnableBody, totpSetupBody,
} from './schemas.js';

export function authRoutes(app: FastifyInstance, { auth, config, loginGuard, totp }: Services): void {
  const clearCookie = (reply: FastifyReply) =>
    reply.header('Set-Cookie', clearedCookie(config.cookieName, config.secureCookies));

  app.post('/auth/invitations', async (request, reply) => {
    const { user } = requireHumanAuth(request);
    const { email } = inviteBody.parse(request.body);
    return reply.status(201).send(await auth.invite(user.id, email));
  });

  app.get('/auth/invitations', async (request) => auth.listInvitations(requireHumanAuth(request).userId));

  app.delete('/auth/invitations/:id', async (request, reply) => {
    const { userId } = requireHumanAuth(request);
    await auth.revokeInvitation(userId, idParams.parse(request.params).id);
    return reply.status(204).send();
  });

  app.get('/me/login-locks', async (request) => {
    const notices = await loginGuard.notices(requireHumanAuth(request).userId);
    return notices.map(({ lockedAt, lockedUntil, ...who }) => ({
      ...who, lockedAt: new Date(lockedAt).toISOString(), lockedUntil: new Date(lockedUntil).toISOString(),
    }));
  });

  app.post('/me/login-locks/seen', async (request, reply) => {
    const { userId } = requireHumanAuth(request);
    await loginGuard.dismiss(userId, Date.parse(loginLocksSeenBody.parse(request.body).lockedAt));
    return reply.status(204).send();
  });

  app.post('/auth/register', async (request, reply) => {
    const body = registerBody.parse(request.body);
    return reply.status(201).send(await auth.register(body));
  });

  app.post('/auth/login', async (request, reply) => {
    const body = loginBody.parse(request.body);
    const { cookieToken, accessToken, refreshToken, user } = await auth.login(body, request.ip);
    if (cookieToken) {
      void reply.header('Set-Cookie', sessionCookie(config.cookieName, cookieToken, {
        maxAgeSeconds: Math.floor(config.sessionMaxMs / 1000), secure: config.secureCookies,
      }));
    }
    return body.clientType === 'extension' ? { user, accessToken, refreshToken } : { user };
  });

  app.post('/auth/refresh', async (request) => {
    const { refreshToken } = refreshBody.parse(request.body);
    const tokens = await auth.refresh(refreshToken);
    return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken };
  });

  app.post('/auth/logout', async (request, reply) => {
    const session = requireHumanAuth(request);
    await auth.logout(session);
    return clearCookie(reply).status(204).send();
  });

  app.post('/me/password', async (request, reply) => {
    const session = requireHumanAuth(request);
    const body = changePasswordBody.parse(request.body);
    const { cookieToken } = await auth.changePassword(session, body);
    if (cookieToken) {
      void reply.header('Set-Cookie', sessionCookie(config.cookieName, cookieToken, {
        maxAgeSeconds: Math.floor(config.sessionMaxMs / 1000), secure: config.secureCookies,
      }));
    }
    return reply.status(204).send();
  });

  app.get('/me/totp', async (request) => totp.status(requireHumanAuth(request).userId));

  app.post('/me/totp/setup', async (request) => {
    const { userId } = requireHumanAuth(request);
    return totp.setup(userId, totpSetupBody.parse(request.body).password);
  });

  app.post('/me/totp/enable', async (request) => {
    const { userId } = requireHumanAuth(request);
    return totp.enable(userId, totpEnableBody.parse(request.body).code);
  });

  app.post('/me/totp/disable', async (request, reply) => {
    const { userId } = requireHumanAuth(request);
    const body = totpDisableBody.parse(request.body);
    await totp.disable(userId, body.password, body.code);
    return reply.status(204).send();
  });

  app.post('/auth/connect-codes', async (request, reply) => {
    const session = requireHumanAuth(request);
    return reply.status(201).send(await auth.createConnectCode(session.userId, connectCodeBody.parse(request.body)));
  });

  app.post('/auth/connect-codes/exchange', async (request) => {
    const { code } = connectCodeExchangeBody.parse(request.body);
    return auth.exchangeConnectCode(code, request.ip);
  });
}
