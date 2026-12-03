export interface ToggleMessageLikeRequest {
  type: "toggleMessageLike"
  userId: string
  messageID: string
  userMessageID?: string
  sessionID: string
  liked: boolean
}

export interface RequestMessageLikeState {
  type: "requestMessageLikeState"
  messageID: string
}

export interface MessageLikeStateMessage {
  type: "messageLikeState"
  messageID: string
  liked: boolean
}

export interface MessageLikeResultMessage {
  type: "messageLikeResult"
  messageID: string
  success: boolean
  liked: boolean
  error?: string
}
