export const useActiveMenu = (id: string) => {
  const active = useState<string | null>("active-file-menu", () => null);
  return computed({
    get: () => active.value === id,
    set: (value: boolean) => {
      if (value) active.value = id;
      else if (active.value === id) active.value = null;
    },
  });
};
