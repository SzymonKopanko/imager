import { randomUUID } from 'node:crypto'
import { isErrorEnvelope, wrap, type ErrorEnvelope } from 'treasure-bin/src/err/index.ts'
import type { Outcome } from '../shared/types'

/**
 * Adapter `ERR` dla imagera: native błędy (fetch, fs, ComfyUI) zamieniane są na
 * koperty kontraktu `docs/contracts/error-envelope.md`. Pola kontraktu zostają
 * snake_case celowo — to kształt kontraktu, nie styl tego repo.
 */

const CODES = {
  comfyUnreachable: 'IMAGER_COMFY_UNREACHABLE',
  comfyUploadFailed: 'IMAGER_COMFY_UPLOAD_FAILED',
  comfyQueueRefused: 'IMAGER_COMFY_QUEUE_REFUSED',
  generationFailed: 'IMAGER_GENERATION_FAILED',
  generationEmpty: 'IMAGER_GENERATION_EMPTY',
  generationTimeout: 'IMAGER_GENERATION_TIMEOUT',
  saveFailed: 'IMAGER_SAVE_FAILED',
  visionFailed: 'IMAGER_VISION_FAILED',
  expandFailed: 'IMAGER_PROMPT_EXPAND_FAILED',
  settingsFailed: 'IMAGER_SETTINGS_FAILED',
  galleryFailed: 'IMAGER_GALLERY_READ_FAILED',
  validation: 'IMAGER_VALIDATION',
  unknown: 'IMAGER_UNKNOWN',
} as const

const TOKEN_SHAPE = /sk-[A-Za-z0-9_-]{6,}|Bearer\s+[A-Za-z0-9._-]+|[0-9a-fA-F]{32,}/g
const DEV_MESSAGE_CAP = 200

export function ok<T>(value: T): Outcome<T> {
  return { ok: true, value }
}

export function fail<T>(error: ErrorEnvelope): Outcome<T> {
  return { ok: false, error }
}

/**
 * Wykonuje pracę i zamienia rzucony błąd na kopertę przez `map`.
 * `map` dostaje oryginalny błąd, więc klasyfikacja robi się na granicy.
 */
export async function guard<T>(
  work: () => Promise<T> | T,
  map: (cause: unknown) => ErrorEnvelope,
): Promise<Outcome<T>> {
  try {
    return ok(await work())
  } catch (e) {
    return fail(map(e))
  }
}

interface EnvelopeInput {
  readonly code: string
  readonly category: ErrorEnvelope['category']
  readonly messageForUser: string
  readonly messageForDev: string
  readonly cause?: unknown
  readonly retry?: ErrorEnvelope['retry']
  readonly details?: Readonly<Record<string, unknown>>
}

export function envelope(input: EnvelopeInput, allowedDetailKeys?: readonly string[]): ErrorEnvelope {
  return wrap(
    {
      code: input.code,
      category: input.category,
      message_for_user: input.messageForUser,
      message_for_dev: input.messageForDev,
      correlation_id: randomUUID(),
      cause: input.cause === undefined ? undefined : safeCause(input.cause),
      retry: input.retry,
      details: input.details,
      // Operacje imagera to akcje użytkownika (kolejkowanie promptu, zapis pliku),
      // więc ślepy retry nie jest bezpieczny — domyślnie nie doradzamy go nigdy.
      nonIdempotent: true,
    },
    { allowedDetailKeys },
  )
}

/** Usuwa kształty tokenów i ucina wiadomość przed wejściem do `message_for_dev`. */
export function redact(text: string): string {
  return text.replace(TOKEN_SHAPE, '[redacted]')
}

function safeCause(cause: unknown): unknown {
  // Koperta przechodzi nienaruszona: `wrap` zagnieżdża ją jako łańcuch przyczyn
  // i przepisuje jej correlation_id na id koperty zewnętrznej (ERR-A002).
  if (isErrorEnvelope(cause)) return cause
  if (cause instanceof Error) return new Error(redact(cause.message).slice(0, DEV_MESSAGE_CAP))
  return redact(String(cause)).slice(0, DEV_MESSAGE_CAP)
}

function isNetworkFailure(cause: unknown): boolean {
  return cause instanceof TypeError && /fetch failed|network|ECONN/i.test(cause.message)
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export function unknownFailure(cause: unknown, activity: string): ErrorEnvelope {
  return envelope({
    code: CODES.unknown,
    category: 'unknown',
    messageForUser: `Coś poszło nie tak podczas ${activity}. Spróbuj ponownie.`,
    messageForDev: 'unclassified failure',
    cause,
  })
}

/** Cała ścieżka generowania: buildWorkflow → queuePrompt → pollResult → fetchImage → zapis. */
export function generationFailure(cause: unknown): ErrorEnvelope {
  const message = messageOf(cause)
  if (isNetworkFailure(cause)) {
    return envelope({
      code: CODES.comfyUnreachable,
      category: 'dependency',
      messageForUser: 'Nie mogę połączyć się z ComfyUI. Uruchom ComfyUI i sprawdź adres w ustawieniach.',
      messageForDev: 'ComfyUI unreachable',
      cause,
    })
  }
  if (message.includes('upload image failed')) {
    return envelope({
      code: CODES.comfyUploadFailed,
      category: 'dependency',
      messageForUser: 'Nie udało się przesłać obrazu do ComfyUI. Sprawdź, czy ComfyUI działa.',
      messageForDev: 'ComfyUI upload failed',
      cause,
    })
  }
  if (message.includes('queue prompt failed')) {
    return envelope({
      code: CODES.comfyQueueRefused,
      category: 'permanent',
      messageForUser: 'ComfyUI odrzucił zlecenie generowania. Sprawdź, czy checkpoint i modele z ustawień są zainstalowane.',
      messageForDev: 'ComfyUI refused the workflow',
      cause,
    })
  }
  if (message.includes('generation failed in ComfyUI')) {
    return envelope({
      code: CODES.generationFailed,
      category: 'permanent',
      messageForUser: 'ComfyUI nie zdołał wygenerować obrazu z tymi ustawieniami. Zmień prompt, checkpoint lub model.',
      messageForDev: 'ComfyUI generation error',
      cause,
    })
  }
  if (message.includes('generation completed without images')) {
    return envelope({
      code: CODES.generationEmpty,
      category: 'permanent',
      messageForUser: 'Generowanie zakończyło się bez obrazu. Spróbuj ponownie z innymi ustawieniami.',
      messageForDev: 'ComfyUI returned no images',
      cause,
    })
  }
  if (message.includes('generation timeout')) {
    return envelope({
      code: CODES.generationTimeout,
      category: 'transient',
      messageForUser: 'Generowanie trwa zbyt długo. Zmniejsz liczbę kroków lub użyj lżejszego modelu.',
      messageForDev: 'ComfyUI generation timeout',
      cause,
    })
  }
  if (message.includes('fetch image failed')) {
    return envelope({
      code: CODES.comfyUnreachable,
      category: 'dependency',
      messageForUser: 'Nie udało się pobrać gotowego obrazu z ComfyUI.',
      messageForDev: 'ComfyUI image download failed',
      cause,
    })
  }
  return unknownFailure(cause, 'generowania obrazu')
}

export function visionFailure(cause: unknown, source: 'ollama' | 'deepseek'): ErrorEnvelope {
  const target =
    source === 'deepseek'
      ? 'klucz API DeepSeek w ustawieniach'
      : 'czy Ollama działa i czy zainstalowany jest model wizyjny'
  return envelope({
    code: CODES.visionFailed,
    category: 'dependency',
    messageForUser: `Nie udało się wygenerować opisu obrazu. Sprawdź ${target}.`,
    messageForDev: `${source} vision failed`,
    cause,
  })
}

export function expandFailure(cause: unknown): ErrorEnvelope {
  return envelope({
    code: CODES.expandFailed,
    category: 'dependency',
    messageForUser: 'Nie udało się rozszerzyć promptu. Sprawdź, czy Ollama działa i czy model jest zainstalowany.',
    messageForDev: 'prompt expansion failed',
    cause,
  })
}

export function settingsFailure(cause: unknown): ErrorEnvelope {
  return envelope({
    code: CODES.settingsFailed,
    category: 'permanent',
    messageForUser: 'Nie udało się zapisać ustawień. Sprawdź uprawnienia do katalogu danych aplikacji.',
    messageForDev: 'settings load or save failed',
    cause,
  })
}

export function galleryFailure(cause: unknown): ErrorEnvelope {
  return envelope({
    code: CODES.galleryFailed,
    category: 'permanent',
    messageForUser: 'Nie udało się odczytać galerii. Sprawdź folder wyjściowy w ustawieniach.',
    messageForDev: 'gallery read failed',
    cause,
  })
}

export function validationFailure(field: 'inputImage' | 'mask'): ErrorEnvelope {
  const messageForUser =
    field === 'mask'
      ? 'Brak maski do inpaintingu. Pomaluj obszar do przegenerowania.'
      : 'Brak obrazu źródłowego dla tej operacji. Wczytaj zdjęcie i spróbuj ponownie.'
  return envelope({
    code: CODES.validation,
    category: 'validation',
    messageForUser,
    messageForDev: `validation failed: ${field}`,
  })
}
