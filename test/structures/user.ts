import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
chai.use(chaiAsPromised);
import 'mocha';
const expect = chai.expect;

import { ImageFormat } from '../../src/constants';
import { ResolvedMember } from '../../src/structures/resolvedMember';
import { User } from '../../src/structures/user';
import { creator, userAnimatedAvatar, userAvatar } from '../__util__/constants';

describe('User', () => {
  describe('constructor', () => {
    it('should apply properties properly', () => {
      const user = new User(userAvatar, creator);

      expect(user).to.include({
        id: userAvatar.id,
        username: userAvatar.username,
        discriminator: userAvatar.discriminator,
        avatar: userAvatar.avatar,
        _flags: userAvatar.public_flags
      });
    });
  });

  describe('.dynamicAvatarURL()', () => {
    const base = 'https://cdn.discordapp.com/avatars/0';

    it('should support AVIF', () => {
      const user = new User(userAvatar, creator);
      expect(user.dynamicAvatarURL('avif', 256)).to.equal(`${base}/avy.avif?size=256`);
    });

    it('should request animated AVIFs for animated avatars', () => {
      const user = new User(userAnimatedAvatar, creator);
      expect(user.dynamicAvatarURL('avif', 256)).to.equal(`${base}/a_vy.avif?size=256&animated=true`);
    });

    it('should request animated WebPs for animated avatars only', () => {
      expect(new User(userAnimatedAvatar, creator).dynamicAvatarURL('webp', 256)).to.equal(
        `${base}/a_vy.webp?size=256&animated=true`
      );
      expect(new User(userAvatar, creator).dynamicAvatarURL('webp', 256)).to.equal(`${base}/avy.webp?size=256`);
    });

    it('should still default to GIF for animated avatars', () => {
      const user = new User(userAnimatedAvatar, creator);
      expect(user.dynamicAvatarURL(undefined, 256)).to.equal(`${base}/a_vy.gif?size=256`);
    });
  });
});

describe('ResolvedMember', () => {
  describe('.dynamicAvatarURL()', () => {
    const getURL = (avatar: string, format: ImageFormat = 'avif') =>
      new ResolvedMember({ avatar, roles: [], permissions: '0' } as any, userAvatar, creator, '1').dynamicAvatarURL(
        format,
        256
      );
    const base = 'https://cdn.discordapp.com/guilds/1/users/0/avatars';

    it('should support AVIF', () => {
      expect(getURL('avy')).to.equal(`${base}/avy.avif?size=256`);
    });

    it('should request animated AVIFs for animated avatars', () => {
      expect(getURL('a_vy')).to.equal(`${base}/a_vy.avif?size=256&animated=true`);
    });

    it('should request animated WebPs for animated avatars only', () => {
      expect(getURL('a_vy', 'webp')).to.equal(`${base}/a_vy.webp?size=256&animated=true`);
      expect(getURL('avy', 'webp')).to.equal(`${base}/avy.webp?size=256`);
    });
  });
});
