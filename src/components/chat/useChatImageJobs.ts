import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ApiConfig,
  Character,
  ChatMessage,
  ChatSession,
  ImageGenConfig,
  MessageImage,
  UserPersona,
  Worldbook,
} from '../../types/index.ts';
import { uid } from '../../utils/id.ts';
import {
  buildImagePrompt,
  formatMediaError,
  generateImage,
  sceneTextForImage,
} from '../../utils/mediaClient.ts';
import { directSceneImage, type SceneDirection } from '../../utils/mediaDirector.ts';
import type { ImageJob } from '../ImageJobDock.tsx';

export interface ImageTarget {
  messageId: string;
  prompt: string;
  direct?: (fresh?: boolean) => Promise<SceneDirection>;
}

export function useChatImageJobs(params: {
  activeSession: ChatSession;
  activeCharacter: Character;
  activeSessionCast: Character[];
  activeWorldbook?: Worldbook;
  personas: UserPersona[];
  apiConfig: ApiConfig;
  imageConfig: ImageGenConfig;
  setMessageImage: (sessionId: string, messageId: string, image: MessageImage) => void;
}) {
  const {
    activeSession,
    activeCharacter,
    activeSessionCast,
    activeWorldbook,
    personas,
    apiConfig,
    imageConfig,
    setMessageImage,
  } = params;

  const [imageTarget, setImageTarget] = useState<ImageTarget | null>(null);
  const [imageJobs, setImageJobs] = useState<ImageJob[]>([]);
  const imageAborts = useRef<Map<string, AbortController>>(new Map());

  useEffect(
    () => () => {
      for (const controller of imageAborts.current.values()) {
        controller.abort();
      }
      imageAborts.current.clear();
    },
    []
  );

  const runImageJob = useCallback(
    (job: ImageJob) => {
      const controller = new AbortController();
      imageAborts.current.set(job.id, controller);
      void generateImage({
        image: imageConfig,
        apiConfig,
        prompt: job.prompt,
        size: job.size,
        signal: controller.signal,
      })
        .then((image) => {
          setImageJobs((prev) =>
            prev.map((item) => (item.id === job.id ? { ...item, status: 'done', image } : item))
          );
        })
        .catch((err) => {
          if ((err as Error)?.name === 'AbortError') return;
          const friendly = formatMediaError(err, 'image');
          setImageJobs((prev) =>
            prev.map((item) =>
              item.id === job.id
                ? { ...item, status: 'error', error: `${friendly.title}：${friendly.hint}` }
                : item
            )
          );
        })
        .finally(() => {
          imageAborts.current.delete(job.id);
        });
    },
    [apiConfig, imageConfig]
  );

  const startImageJob = useCallback(
    ({ prompt, size }: { prompt: string; size: string }) => {
      if (!imageTarget) return;
      const job: ImageJob = {
        id: uid('imgjob'),
        sessionId: activeSession.id,
        sessionTitle: activeSession.title,
        messageId: imageTarget.messageId,
        prompt,
        size,
        status: 'running',
      };
      setImageJobs((prev) => {
        if (prev.length >= 3) {
          for (const dropped of prev.slice(0, prev.length - 2)) {
            imageAborts.current.get(dropped.id)?.abort();
            imageAborts.current.delete(dropped.id);
          }
        }
        return [...prev.slice(-2), job];
      });
      setImageTarget(null);
      runImageJob(job);
    },
    [activeSession.id, activeSession.title, imageTarget, runImageJob]
  );

  const openImageStudio = useCallback(
    (msg: ChatMessage, content: string) => {
      const imageSubjectFor = () => {
        if (msg.speakerId && msg.speakerName) {
          const cast = activeSessionCast.find((c) => c.id === msg.speakerId);
          if (cast) {
            return {
              name: cast.name,
              description: [cast.appearance, cast.tagline, cast.personality]
                .filter(Boolean)
                .join('；'),
            };
          }
          const persona = personas.find((p) => p.id === msg.speakerId);
          if (persona) return { name: persona.name, description: persona.description };
          return { name: msg.speakerName, description: '' };
        }
        return {
          name: activeCharacter.name,
          description: [
            activeCharacter.appearance,
            activeCharacter.tagline,
            activeCharacter.personality,
          ]
            .filter(Boolean)
            .join('；'),
        };
      };

      const targetChar = msg.speakerId
        ? activeSessionCast.find((c) => c.id === msg.speakerId) ?? activeCharacter
        : activeCharacter;

      const index = activeSession.messages.findIndex((m) => m.id === msg.id);
      const previousText =
        index > 0 ? activeSession.messages[index - 1]?.content.trim() : undefined;

      setImageTarget({
        messageId: msg.id,
        prompt: buildImagePrompt({
          subject: imageSubjectFor(),
          scene: sceneTextForImage(content),
          stylePrompt: imageConfig.stylePrompt,
        }),
        direct: imageConfig.autoPrompt
          ? (fresh?: boolean) =>
              directSceneImage({
                character: targetChar,
                text: content,
                previousText,
                worldbook: activeWorldbook,
                stylePrompt: imageConfig.stylePrompt,
                apiConfig,
                fresh,
              })
          : undefined,
      });
    },
    [
      activeCharacter,
      activeSession.messages,
      activeSessionCast,
      activeWorldbook,
      apiConfig,
      imageConfig.autoPrompt,
      imageConfig.stylePrompt,
      personas,
    ]
  );

  const adoptImageJob = useCallback(
    (id: string) => {
      const job = imageJobs.find((item) => item.id === id);
      if (!job?.image) return;
      setMessageImage(job.sessionId, job.messageId, job.image);
      setImageJobs((prev) => prev.filter((item) => item.id !== id));
    },
    [imageJobs, setMessageImage]
  );

  const retryImageJob = useCallback(
    (id: string) => {
      const job = imageJobs.find((item) => item.id === id);
      if (!job) return;
      const next: ImageJob = {
        ...job,
        status: 'running',
        image: undefined,
        error: undefined,
      };
      setImageJobs((prev) => prev.map((item) => (item.id === id ? next : item)));
      runImageJob(next);
    },
    [imageJobs, runImageJob]
  );

  const dismissImageJob = useCallback((id: string) => {
    imageAborts.current.get(id)?.abort();
    imageAborts.current.delete(id);
    setImageJobs((prev) => prev.filter((item) => item.id !== id));
  }, []);

  return {
    imageTarget,
    setImageTarget,
    imageJobs,
    startImageJob,
    openImageStudio,
    adoptImageJob,
    retryImageJob,
    dismissImageJob,
  };
}
