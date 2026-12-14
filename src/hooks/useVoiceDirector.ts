import { useCallback, useRef, useState } from 'react';
import { useAppActions, useAppConfig, useAppEntities } from '../store/useAppStore.ts';
import {
  canUseDirectorModel,
  characterSignature,
  inferVoiceProfile,
} from '../utils/mediaDirector.ts';
import type { Character, VoiceProfile } from '../types/index.ts';
import type { SpeechProfile } from './useSpeech.ts';

/**
 * 朗读前先问一句「这个人该怎么说话」。
 *
 * - 角色卡改过（指纹不匹配）才会重新推断，平时零成本；
 * - 角色卡里手填的音色永远优先，推断只补它没说的部分（语速、演绎提示、性别年龄）；
 * - 推断失败不报错，退回关键词规则，绝不挡住朗读。
 */
export function useVoiceDirector() {
  const config = useAppConfig();
  const entities = useAppEntities();
  const actions = useAppActions();
  const setCharacterVoiceProfile = actions.setCharacterVoiceProfile;
  const [preparingId, setPreparingId] = useState<string | null>(null);
  const inflight = useRef(new Map<string, Promise<VoiceProfile>>());

  /** 把角色卡 + 画像合成「这次朗读该用的参数」 */
  const compose = useCallback((character: Character, profile: VoiceProfile): SpeechProfile => {
    return {
      // 手填的优先：用户明确指定过的音色不该被推断覆盖
      voice: character.voice?.trim() || profile.voice,
      speed: profile.speed,
      direction: profile.direction,
      gender: profile.gender,
      age: profile.age,
    };
  }, []);

  const resolve = useCallback(
    async (target: Character): Promise<SpeechProfile | null> => {
      // 用最新的角色卡，避免编辑中的旧副本被当成依据
      const character = entities.characters.find((c) => c.id === target.id) ?? target;

      if (!config.mediaConfig.voice.autoFromCard) {
        return character.voice?.trim() ? { voice: character.voice.trim() } : null;
      }

      const signature = characterSignature(character);
      // 关键词兜底的结果只在「仍然没有模型可用」时复用：一旦配好了模型，
      // 这条兜底画像该被模型判断覆盖掉，而不是永远占着缓存。
      const cached = character.voiceProfile;
      const cacheUsable =
        cached?.key === signature && (cached.source === 'llm' || !canUseDirectorModel(config.apiConfig));
      if (cacheUsable && cached) {
        return compose(character, cached);
      }

      let task = inflight.current.get(character.id);
      if (!task) {
        task = inferVoiceProfile(character, config.apiConfig);
        inflight.current.set(character.id, task);
        void task.finally(() => inflight.current.delete(character.id));
      }
      setPreparingId(character.id);
      try {
        const profile = await task;
        setCharacterVoiceProfile(character.id, profile);
        return compose(character, profile);
      } catch {
        return character.voice?.trim() ? { voice: character.voice.trim() } : null;
      } finally {
        setPreparingId(null);
      }
    },
    [entities.characters, config.apiConfig, config.mediaConfig.voice.autoFromCard, compose, setCharacterVoiceProfile]
  );

  /** 只读：给设置界面展示「现在推断成什么样」，不会触发新的推断 */
  const peek = useCallback(
    (character: Character): VoiceProfile | null => {
      const profile = character.voiceProfile;
      if (!profile || profile.key !== characterSignature(character)) return null;
      // 规则兜底的画像在有模型时属于「待升级」，不当成最终结论展示
      if (profile.source === 'rule' && canUseDirectorModel(config.apiConfig)) return null;
      return profile;
    },
    [config.apiConfig]
  );

  return { resolve, peek, preparingId };
}
