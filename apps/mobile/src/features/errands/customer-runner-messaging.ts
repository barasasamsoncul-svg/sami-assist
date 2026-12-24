
import { apiRequest } from "@/api";

const CUSTOMER_ERRAND_API = "/api/customer/errands";

export type CustomerRunnerProfile = {
  id: string | null;
  name: string;
  phone?: string | null;
  rating?: number | null;
  avatarUrl: string | null;
};

export type CustomerRunnerMessage = {
  id: string;
  senderType: "customer" | "runner";
  senderRef: string;
  senderName: string;
  message: string;
  createdAt: string;
  readAt: string | null;
};

export type CustomerRunnerConversation = {
  customer: CustomerRunnerProfile;
  runner: CustomerRunnerProfile;
};

export type CustomerRunnerConversationResponse = {
  conversation: CustomerRunnerConversation;
  messages: CustomerRunnerMessage[];
  unreadCount: number;
};

export type CustomerRunnerMessagesResponse = {
  messages: CustomerRunnerMessage[];
  unreadCount: number;
};

export type CustomerRunnerUnreadResponse = {
  unreadCount: number;
};

export type SendCustomerRunnerMessageResponse = {
  message: CustomerRunnerMessage;
};

export type MarkCustomerRunnerMessagesReadResponse = {
  success: boolean;
  markedCount: number;
  unreadCount: number;
};

function messagesEndpoint(errandId: string): string {
  const id = errandId.trim();

  if (!id) {
    throw new Error("Errand ID is required for Runner messaging.");
  }

  return `${CUSTOMER_ERRAND_API}/${encodeURIComponent(id)}/messages`;
}

export async function getCustomerRunnerConversation(
  errandId: string,
): Promise<CustomerRunnerConversationResponse> {
  const response =
    await apiRequest<CustomerRunnerConversationResponse>(
      messagesEndpoint(errandId),
    );

  if (
    !response ||
    !response.conversation ||
    !Array.isArray(response.messages)
  ) {
    throw new Error("The Runner conversation response is invalid.");
  }

  return response;
}

export async function getCustomerRunnerMessages(
  errandId: string,
): Promise<CustomerRunnerMessagesResponse> {
  const response =
    await apiRequest<CustomerRunnerMessagesResponse>(
      `${messagesEndpoint(errandId)}?view=messages`,
    );

  if (!response || !Array.isArray(response.messages)) {
    throw new Error("The conversation messages response is invalid.");
  }

  return response;
}

export async function getCustomerRunnerUnreadCount(
  errandId: string,
): Promise<number> {
  const response =
    await apiRequest<CustomerRunnerUnreadResponse>(
      `${messagesEndpoint(errandId)}?view=unread`,
    );

  const count = Number(response?.unreadCount);

  if (!Number.isInteger(count) || count < 0) {
    throw new Error("The unread message count is invalid.");
  }

  return count;
}

export async function sendCustomerRunnerMessage(
  errandId: string,
  message: string,
  clientMessageId: string,
): Promise<CustomerRunnerMessage> {
  const cleanedMessage = message.trim();

  if (!cleanedMessage) {
    throw new Error("Enter a message before sending.");
  }

  if (cleanedMessage.length > 4000) {
    throw new Error("Messages cannot exceed 4,000 characters.");
  }

  if (!/^[A-Za-z0-9_-]{10,100}$/.test(clientMessageId)) {
    throw new Error("A valid message request identifier is required.");
  }

  const response =
    await apiRequest<SendCustomerRunnerMessageResponse>(
      messagesEndpoint(errandId),
      {
        method: "POST",
        body: {
          message: cleanedMessage,
          clientMessageId,
        },
      },
    );

  if (!response?.message?.id) {
    throw new Error("The server did not confirm the message.");
  }

  return response.message;
}

export async function markCustomerRunnerMessagesRead(
  errandId: string,
): Promise<MarkCustomerRunnerMessagesReadResponse> {
  const response =
    await apiRequest<MarkCustomerRunnerMessagesReadResponse>(
      messagesEndpoint(errandId),
      {
        method: "POST",
        body: {
          action: "mark_read",
        },
      },
    );

  if (response?.success !== true) {
    throw new Error("The messages could not be marked as read.");
  }

  return response;
}
