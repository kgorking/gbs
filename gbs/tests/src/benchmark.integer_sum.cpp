import gs;

benchmark integer_sum("integer sum", [](benchmark::context& context) {
	// Setup before the first keep_running() call is not measured.
	unsigned long long total = 0;
	for (unsigned long long i = 0; i < 1'000; ++i)
		total += i;

	while (context.keep_running()) {
		total += context.iteration();
	}

	gs::benchmarking::do_not_optimize(total);
});
