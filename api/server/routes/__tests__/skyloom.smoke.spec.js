describe('skyloom routes wiring', () => {
  const router = () => require('../skyloom');
  const find = (path, method) =>
    router().stack.find((layer) => layer.route?.path === path && layer.route.methods[method])
      ?.route;

  it('loads the skyloom router without throwing', () => {
    expect(() => router()).not.toThrow();
  });

  it.each([
    ['/status', 'get'],
    ['/connect', 'post'],
    ['/sync-now', 'post'],
    ['/disconnect', 'post'],
  ])('registers %s %s', (path, method) => {
    expect(find(path, method)).toBeDefined();
  });
});
