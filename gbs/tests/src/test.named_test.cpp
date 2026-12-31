import gs;

test inputs_from_http("inputs from http", [] {
	test::equals(2 + 2, 4);
});

test named_test_has_spaces("named test has spaces", [] {
	test::is_true(true);
});
