import {
  CLIENT_CAPABILITIES_META_KEY,
  inputRequired,
  inputResponse,
  type InputRequiredResult,
  type ServerContext,
} from '@modelcontextprotocol/server';
import * as z from 'zod';
import { AppError } from '../domain/errors.ts';
import { rupees } from '../domain/money.ts';
import type { PlaceInput } from '../services/checkout.ts';
import type { ToolContext } from './tools.ts';

/**
 * Some apps let a server put a question in front of the person directly, past the model ("elicitation").
 * Where that is possible, the two moments that need a human really get one: the model cannot answer for them.
 */
export function humanChannel(ctx: ServerContext) {
  const envelope = ctx.mcpReq.envelope as Record<string, any> | undefined;
  const elicitation = envelope?.[CLIENT_CAPABILITIES_META_KEY]?.elicitation as Record<string, unknown> | undefined;
  if (!elicitation) return null;
  const forms = 'form' in elicitation || !('url' in elicitation); // an empty object means forms
  return { canAsk: forms, canOpenLinks: 'url' in elicitation, responses: ctx.mcpReq.inputResponses };
}
export type HumanChannel = NonNullable<ReturnType<typeof humanChannel>>;

const agreement = z.object({ confirm: z.boolean().meta({ title: 'Yes, place this order' }) });

/** place_order for apps with a direct line to the person. Runs again with their answer after they have replied. */
export async function placeWithHuman(
  args: PlaceInput,
  { services: s, userId, actor }: ToolContext,
  human: HumanChannel,
  origin: string,
): Promise<object | InputRequiredResult> {
  const reply = inputResponse(human.responses, 'confirm');
  const answered = reply.kind === 'elicit';
  if (answered && reply.action !== 'accept') throw declined();
  const said = answered ? agreement.safeParse(reply.content) : null;
  if (said && !(said.success && said.data.confirm)) throw declined();

  // The model's word for a second yes does not count here, because the person can be asked.
  const input: PlaceInput = human.canAsk ? { confirmation_id: args.confirmation_id } : args;
  const place = async (more: Partial<PlaceInput> = {}) => ({
    order: await s.checkout.place(userId, { ...input, ...more }, actor),
  });
  const ask = (message: string) =>
    inputRequired({ inputRequests: { confirm: inputRequired.elicit({ message, requestedSchema: agreement }) } });

  try {
    return await place();
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const total = rupees(Number(error.details.total ?? 0));
    if (error.code === 'SECOND_CONFIRMATION_REQUIRED' && human.canAsk) {
      if (said) return place({ second_confirmation_id: String(error.details.second_confirmation_id) });
      return ask(`This order is ${total}, which is a lot for one meal. Place it?`);
    }
    if (error.code === 'OVER_BUDGET_CONFIRMATION_REQUIRED' && human.canAsk) {
      if (said) return place({ accept_over_budget: true });
      return ask(
        `This order is ${total}, over your usual budget of ${rupees(Number(error.details.usual_budget))}. Place it?`,
      );
    }
    if (error.code === 'APPROVAL_REQUIRED' && human.canOpenLinks) {
      const opened = inputResponse(human.responses, 'approve');
      if (opened.kind === 'elicit' && opened.action !== 'accept') throw declined();
      if (opened.kind === 'missing') {
        const url = `${origin}${error.details.approve_path}`;
        const message = `Approve this ${total} order in Twiggy.`;
        return inputRequired({ inputRequests: { approve: inputRequired.elicitUrl({ message, url }) } });
      }
    }
    throw error;
  }
}

const declined = () =>
  new AppError(
    'DECLINED',
    'The user was asked directly and said no. Nothing was ordered. Ask what they would like to change.',
  );
