export const coreStrings = {
  genericError: (ref: string) => `Something went wrong (ref: ${ref}). Please try again or contact an Admin.`,
  noPermission: "You don't have permission to do this.",
  unknownInteraction: 'This button is no longer valid. Please use the latest panel.',
  guildOnly: 'This can only be used inside the server.',
} as const;
