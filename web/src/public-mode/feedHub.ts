let present = false;

export const markFeedHub = (value: boolean): void => {
  present = value;
};

export const hasFeedHub = (): boolean => present;
